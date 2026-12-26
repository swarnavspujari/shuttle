// @ts-check
/**
 * Step capture through the real pipeline (S-11, S-12, contracts 5.4): the page script, the
 * service worker (sender checks, `captureVisibleTab`), the recorder (selectors, instructions,
 * merging, blurred screenshots in OPFS) and the pill's step announcement.
 */

import { startFakeServer } from './fake-server.mjs';
import { expect, test } from './fixtures.js';
import { ask, openSender, tabIdOf, tabOptions, waitForRec } from './recorder-driver.js';
import { delay, pollUntil } from './util.js';

test.use({ extraBrowserArgs: ['--autoplay-policy=no-user-gesture-required'] });

/** @type {import('./fake-server.mjs').FakeServer} */
let server;
test.beforeEach(async () => {
  server = await startFakeServer();
});
test.afterEach(async () => {
  await server.stop();
});

/**
 * Sum of absolute differences between neighbouring pixels (luminance) in a region: high for text
 * and borders, near zero for a blurred area.
 * @param {import('@playwright/test').Page} page An extension page.
 * @param {Blob|string} source A stored file path (`steps/x.webp`) of `videoId`, or a data URL.
 * @param {string} videoId
 * @param {{ x: number, y: number, width: number, height: number }} rect CSS px.
 * @param {number} cssWidth Width of the page in CSS px (the image is scaled to it).
 */
function edgeEnergy(page, source, videoId, rect, cssWidth) {
  return page.evaluate(
    async ({ source, videoId, rect, cssWidth }) => {
      /** @type {Blob} */
      let blob;
      if (typeof source === 'string' && source.startsWith('data:')) {
        blob = await (await fetch(source)).blob();
      } else {
        const root = await navigator.storage.getDirectory();
        const dir = await (await (await root.getDirectoryHandle('videos')).getDirectoryHandle(videoId)).getDirectoryHandle('steps');
        blob = await (await dir.getFileHandle(String(source).replace('steps/', ''))).getFile();
      }
      const bitmap = await createImageBitmap(blob);
      const k = bitmap.width / cssWidth;
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const ctx = /** @type {OffscreenCanvasRenderingContext2D} */ (canvas.getContext('2d'));
      ctx.drawImage(bitmap, 0, 0);
      const x = Math.round(rect.x * k);
      const y = Math.round(rect.y * k);
      const w = Math.max(2, Math.round(rect.width * k));
      const h = Math.max(2, Math.round(rect.height * k));
      const px = ctx.getImageData(x, y, w, h).data;
      const lum = (/** @type {number} */ i) => 0.3 * (px[i] ?? 0) + 0.59 * (px[i + 1] ?? 0) + 0.11 * (px[i + 2] ?? 0);
      let sum = 0;
      for (let yy = 0; yy < h; yy += 1) {
        for (let xx = 1; xx < w; xx += 1) sum += Math.abs(lum((yy * w + xx) * 4) - lum((yy * w + xx - 1) * 4));
      }
      return sum / (w * h);
    },
    { source: typeof source === 'string' ? source : '', videoId, rect, cssWidth },
  );
}

test('steps on a login form: clicks and typing become steps; private values never stored; private fields blurred in the screenshots (S-11, S-12 AC3)', async ({
  context,
  extensionId,
  serviceWorker,
}) => {
  test.setTimeout(90_000);
  const page = await context.newPage();
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto(`${server.origin}/pages/login.html`);
  const tabId = await tabIdOf(serviceWorker, `${server.origin}/pages/login.html`);
  const popup = await openSender(context, extensionId, 'popup');
  const { sessionId, videoId } = await ask(popup, 'sw', 'sw/rec-start', {
    options: tabOptions({ captureSteps: true, tabAudio: false }),
    tabId,
    streamId: null,
  });
  await waitForRec(popup, (r) => r?.state === 'recording', 'recording');
  // The service worker mounts the pill and starts step capture in the page.
  await pollUntil(() => page.frames().some((f) => f.url().includes('src/page/frames/pill.html')), { message: 'the pill frame' });
  await delay(800);

  const password = page.locator('#password');
  const passwordBox = /** @type {{ x: number, y: number, width: number, height: number }} */ (await password.boundingBox());
  await page.locator('#note').click();
  await page.keyboard.type('Ship it on Monday');
  await delay(600);
  await password.click();
  await page.keyboard.type('hunter22secret');
  await delay(600);
  await page.locator('#login').click();
  await waitForRec(popup, (r) => (r?.stepCount ?? 0) >= 3, 'three steps');
  await delay(1500);

  // The pill reads the new step out (polite live region in the pill frame).
  const pill = /** @type {import('@playwright/test').Frame} */ (page.frames().find((f) => f.url().includes('pill.html')));
  await expect(pill.locator('[aria-live="polite"]').first()).toContainText(/^Step \d+: /);

  await ask(popup, 'offscreen', 'off/command', { sessionId, command: 'stop', reason: 'stopped' });
  await waitForRec(popup, (r) => r === null, 'idle');

  const steps = /** @type {Record<string, any>[]} */ (
    await popup.evaluate(async (id) => (await import(chrome.runtime.getURL('src/store/db.js'))).getSteps(id), videoId)
  );
  console.log(`steps: ${steps.map((s) => `${s.action} "${s.instruction}" value=${JSON.stringify(s.value)} shot=${Boolean(s.shotFile)}`).join(' | ')}`);
  // The first page is where the session started: no navigate step for it.
  expect(steps[0]?.action).not.toBe('navigate');
  // Clicking into a text field and typing is one `type` step (pattern-format 2).
  const actions = steps.map((s) => s.action);
  expect(actions).toEqual(['type', 'type', 'click']);
  const note = /** @type {Record<string, any>} */ (steps[0]);
  expect(note.value).toBe('Ship it on Monday');
  expect(note.instruction).toContain('Note');
  expect(steps.every((s) => s.shotFile)).toBe(true);
  const pw = /** @type {Record<string, any>} */ (steps[1]);
  expect(pw.value).toBeNull();
  expect(pw.redacted).toBe(true);
  expect(pw.redactedKind).toBe('password');
  // The typed password is nowhere in the stored steps.
  expect(JSON.stringify(steps)).not.toContain('hunter22secret');
  expect(steps[2]?.target?.name).toBe('Log in');
  expect(steps[2]?.target?.selectors?.[0]?.kind).toBe('role');

  // The password field is blurred in the screenshot of the last step; the Note field is not.
  const last = /** @type {Record<string, any>} */ (steps[2]);
  expect(last.shotFile).toBeTruthy();
  const noteBox = /** @type {{ x: number, y: number, width: number, height: number }} */ (await page.locator('#note').boundingBox());
  const blurred = await edgeEnergy(popup, `steps/${last.shotFile}`, videoId, passwordBox, 1280);
  const sharp = await edgeEnergy(popup, `steps/${last.shotFile}`, videoId, noteBox, 1280);
  console.log(`edge energy: password ${blurred.toFixed(2)}, note ${sharp.toFixed(2)}`);
  expect(blurred).toBeLessThan(sharp / 4);
});

/**
 * Starts a steps-only session on `page` (already loaded) and waits until the page script runs.
 * @param {import('@playwright/test').BrowserContext} context
 * @param {string} extensionId
 * @param {import('@playwright/test').Worker} serviceWorker
 * @param {string} url
 * @param {import('@playwright/test').Page} recorded
 */
async function startStepsOnly(context, extensionId, serviceWorker, url, recorded) {
  const tabId = await tabIdOf(serviceWorker, url);
  const popup = await openSender(context, extensionId, 'popup');
  const { sessionId, videoId } = await ask(popup, 'sw', 'sw/rec-start', {
    options: { kind: 'steps', source: null, camera: false, cameraDeviceId: null, mic: false, micDeviceId: null, tabAudio: false, captureSteps: true, quality: 'standard', countdown: false, keepHere: false },
    tabId,
    streamId: null,
  });
  await waitForRec(popup, (r) => r?.state === 'recording', 'recording');
  // The helper page opened a tab; the recorded tab goes back to the front, as after a popup.
  await recorded.bringToFront();
  await delay(1500);
  return { popup, sessionId, videoId };
}

/**
 * @param {import('@playwright/test').Page} popup
 * @param {string} sessionId
 * @param {string} videoId
 * @returns {Promise<Record<string, any>[]>}
 */
async function stopAndRead(popup, sessionId, videoId) {
  await ask(popup, 'offscreen', 'off/command', { sessionId, command: 'stop', reason: 'stopped' });
  await waitForRec(popup, (r) => r === null, 'idle');
  return popup.evaluate(async (id) => (await import(chrome.runtime.getURL('src/store/db.js'))).getSteps(id), videoId);
}

test('review 1: a recorded tab that navigates while another tab is in front never stores a picture of the other tab', async ({
  context,
  extensionId,
  serviceWorker,
}) => {
  test.setTimeout(90_000);
  const page = await context.newPage();
  await page.setViewportSize({ width: 1280, height: 720 });
  const url = `${server.origin}/pages/login.html`;
  await page.goto(url);
  await page.bringToFront();
  const { popup, sessionId, videoId } = await startStepsOnly(context, extensionId, serviceWorker, url, page);
  await page.locator('#login').click();
  await delay(800);
  // The recorded page navigates on its own (same-document navigations, no user action).
  await page.evaluate(() => {
    const nav = /** @type {any} */ (window).navigation;
    nav.addEventListener('navigate', (/** @type {any} */ e) => {
      if (e.canIntercept) e.intercept();
    });
    let n = 0;
    setInterval(() => nav.navigate(`/pages/login.html?n=${(n += 1)}`), 2500);
  });
  const other = await context.newPage();
  await other.setViewportSize({ width: 1280, height: 720 });
  await other.setContent('<body style="margin:0;background:#e00010;color:#fff;font:60px system-ui">PRIVATE INBOX OF ANOTHER TAB</body>');
  await other.bringToFront();
  await delay(6000);
  await page.bringToFront();
  await delay(5000);
  const steps = await stopAndRead(popup, sessionId, videoId);
  const shots = steps.map((s) => s.shotFile).filter(Boolean);
  console.log(`steps: ${steps.map((s) => `${s.action} shot=${Boolean(s.shotFile)} noPicture=${s.noPicture}`).join(' | ')}`);
  const red = await popup.evaluate(
    async ({ videoId, shots }) => {
      const root = await navigator.storage.getDirectory();
      const dir = await (await (await root.getDirectoryHandle('videos')).getDirectoryHandle(videoId)).getDirectoryHandle('steps');
      const out = [];
      for (const name of shots) {
        const bitmap = await createImageBitmap(await (await dir.getFileHandle(name)).getFile());
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
        const ctx = /** @type {OffscreenCanvasRenderingContext2D} */ (canvas.getContext('2d'));
        ctx.drawImage(bitmap, 0, 0);
        const px = ctx.getImageData(0, 0, bitmap.width, bitmap.height).data;
        let n = 0;
        for (let i = 0; i < px.length; i += 4) if ((px[i] ?? 0) > 200 && (px[i + 1] ?? 0) < 60 && (px[i + 2] ?? 0) < 60) n += 1;
        out.push(n / (px.length / 4));
      }
      return out;
    },
    { videoId, shots },
  );
  console.log(`red fraction per stored picture: ${red.map((r) => r.toFixed(3)).join(', ')}`);
  // At least one navigate step (the page went on navigating after the tab came back).
  expect(steps.some((s) => s.action === 'navigate')).toBe(true);
  expect(red.every((r) => r < 0.01)).toBe(true);
});

test('review 5: the stored picture blurs the top page, a cross-origin frame whole, when the step happens inside a frame', async ({
  context,
  extensionId,
  serviceWorker,
}) => {
  test.setTimeout(90_000);
  const other = await startFakeServer();
  try {
    const page = await context.newPage();
    await page.setViewportSize({ width: 1280, height: 720 });
    const url = `${server.origin}/pages/checkout.html?xo=${encodeURIComponent(other.origin)}`;
    await page.goto(url);
    await page.frameLocator('#xo').getByRole('button', { name: 'Pay now' }).waitFor();
    await page.frameLocator('#xo').locator('#cc').fill('5555 5555 5555 4444');
    await page.bringToFront();
    const { popup, sessionId, videoId } = await startStepsOnly(context, extensionId, serviceWorker, url, page);
    // A step inside the same-site frame, then one inside the cross-origin frame.
    await page.frameLocator('#same').getByRole('button', { name: 'Same-site button' }).click();
    await delay(1200);
    await page.frameLocator('#xo').getByRole('button', { name: 'Pay now' }).click();
    await delay(1500);
    const steps = await stopAndRead(popup, sessionId, videoId);
    console.log(`steps: ${steps.map((s) => `${s.action} "${s.instruction}" shot=${Boolean(s.shotFile)} frame=${Boolean(s.frame)}`).join(' | ')}`);
    const clicks = steps.filter((s) => s.action === 'click' && s.frame);
    expect(clicks.length).toBe(2);
    /** @param {string} sel */
    const box = async (sel) => /** @type {{ x: number, y: number, width: number, height: number }} */ (await page.locator(sel).boundingBox());
    const [pw, cc, xo, note] = [await box('#pw'), await box('#cc'), await box('#xo'), await box('#note')];
    for (const step of clicks) {
      expect(step.shotFile).toBeTruthy();
      const file = `steps/${step.shotFile}`;
      const sharp = await edgeEnergy(popup, file, videoId, note, 1280);
      const values = {
        password: await edgeEnergy(popup, file, videoId, pw, 1280),
        card: await edgeEnergy(popup, file, videoId, cc, 1280),
        crossOriginFrame: await edgeEnergy(popup, file, videoId, { x: xo.x + 8, y: xo.y + 8, width: xo.width - 16, height: xo.height - 16 }, 1280),
      };
      console.log(`edge energy (${step.instruction}): note ${sharp.toFixed(2)} ${JSON.stringify(values)}`);
      for (const v of Object.values(values)) expect(v).toBeLessThan(sharp / 4);
    }
  } finally {
    await other.stop();
  }
});
