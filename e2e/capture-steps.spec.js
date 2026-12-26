// @ts-check
/**
 * Step pictures (UX evaluation items 3 and 2f):
 *
 *  - Step pictures never show Shuttle's own page UI (the pill), in tab video and steps-only
 *    sessions.
 *  - A click on a link that opens a page still gets a picture of the page it was made on, and
 *    never one of the next page.
 *
 * Set SHUTTLE_UX_SHOTS to a folder to also save the step pictures there (to look at them).
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { startFakeServer } from './fake-server.mjs';
import { expect, test } from './fixtures.js';
import { ask, openSender, tabIdOf, tabOptions, waitForRec } from './recorder-driver.js';
import { delay, pollUntil } from './util.js';

test.use({ extraBrowserArgs: ['--autoplay-policy=no-user-gesture-required'] });

/** @typedef {import('@playwright/test').Page} Page */
/** @typedef {{ x: number, y: number, width: number, height: number }} Rect */

/** Background of the fixture page shot-a.html, and of shot-b.html. */
const PAGE_A = [240, 200, 80];
const PAGE_B = [40, 90, 200];

/** @type {import('./fake-server.mjs').FakeServer} */
let server;
test.beforeEach(async () => {
  server = await startFakeServer();
});
test.afterEach(async () => {
  await server.stop();
});

/**
 * Starts a session on the recorded page and waits until it records.
 * @param {Page} popup
 * @param {number} tabId
 * @param {Record<string, unknown>} options
 */
async function start(popup, tabId, options) {
  const { sessionId, videoId } = await ask(popup, 'sw', 'sw/rec-start', { options, tabId, streamId: null });
  await waitForRec(popup, (r) => r?.state === 'recording', 'recording');
  return { sessionId, videoId };
}

/** @param {Record<string, unknown>} [o] */
const stepsOnly = (o = {}) => ({
  kind: 'steps', source: null, camera: false, cameraDeviceId: null, mic: false, micDeviceId: null,
  tabAudio: false, captureSteps: true, quality: 'standard', countdown: false, keepHere: false, ...o,
});

/**
 * @param {Page} popup
 * @param {string} sessionId
 * @param {string} videoId
 * @returns {Promise<Record<string, any>[]>}
 */
async function stopAndRead(popup, sessionId, videoId) {
  await ask(popup, 'offscreen', 'off/command', { sessionId, command: 'stop', reason: 'stopped' });
  await waitForRec(popup, (r) => r === null, 'idle');
  return popup.evaluate(async (id) => (await import(chrome.runtime.getURL('src/store/db.js'))).getSteps(id), videoId);
}

/**
 * Colour statistics of a stored step picture.
 * @param {Page} popup An extension page.
 * @param {string} videoId
 * @param {string} file The step's `shotFile`.
 * @param {{ rect: Rect|null, cssWidth: number, colors: number[][], save?: string }} o `rect` in CSS
 *   px (null: the whole picture); `colors` to count.
 * @returns {Promise<{ near: number[], width: number, height: number }>} Per colour, the share of
 *   the pixels within 40 of it.
 */
async function pictureStats(popup, videoId, file, o) {
  const out = await popup.evaluate(
    async ({ videoId, file, rect, cssWidth, colors }) => {
      const root = await navigator.storage.getDirectory();
      const dir = await (await (await root.getDirectoryHandle('videos')).getDirectoryHandle(videoId)).getDirectoryHandle('steps');
      const blob = await (await dir.getFileHandle(file)).getFile();
      const bitmap = await createImageBitmap(blob);
      const k = bitmap.width / cssWidth;
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const ctx = /** @type {OffscreenCanvasRenderingContext2D} */ (canvas.getContext('2d'));
      ctx.drawImage(bitmap, 0, 0);
      const r = rect ?? { x: 0, y: 0, width: cssWidth, height: bitmap.height / k };
      const x = Math.max(0, Math.round(r.x * k));
      const y = Math.max(0, Math.round(r.y * k));
      const w = Math.min(bitmap.width - x, Math.max(1, Math.round(r.width * k)));
      const h = Math.min(bitmap.height - y, Math.max(1, Math.round(r.height * k)));
      const px = ctx.getImageData(x, y, w, h).data;
      const near = colors.map(() => 0);
      for (let i = 0; i < px.length; i += 4) {
        colors.forEach((c, j) => {
          const d = Math.abs((px[i] ?? 0) - (c[0] ?? 0)) + Math.abs((px[i + 1] ?? 0) - (c[1] ?? 0)) + Math.abs((px[i + 2] ?? 0) - (c[2] ?? 0));
          if (d <= 40) near[j] = (near[j] ?? 0) + 1;
        });
      }
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let bin = '';
      for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i] ?? 0);
      return { near: near.map((n) => n / (w * h)), width: bitmap.width, height: bitmap.height, data: btoa(bin) };
    },
    { videoId, file, rect: o.rect, cssWidth: o.cssWidth, colors: o.colors },
  );
  const dirOut = process.env['SHUTTLE_UX_SHOTS'];
  if (dirOut && o.save) {
    await fs.mkdir(dirOut, { recursive: true });
    await fs.writeFile(path.join(dirOut, `${o.save}.webp`), Buffer.from(out.data, 'base64'));
  }
  return { near: out.near, width: out.width, height: out.height };
}

/**
 * Waits for the pill and returns its place in the page (CSS px).
 * @param {Page} page
 * @returns {Promise<Rect>}
 */
async function pillBox(page) {
  const frame = await pollUntil(() => page.frames().find((f) => f.url().includes('src/page/frames/pill.html')), { message: 'the pill frame' });
  const el = await frame.frameElement();
  return pollUntil(async () => {
    const box = await el.boundingBox();
    return box && box.width > 40 && box.height > 20 ? box : null;
  }, { message: 'the pill in place' });
}

test('typing twice in one field keeps the picture of the second time', async ({ context, extensionId, serviceWorker }) => {
  const page = await context.newPage();
  await page.setViewportSize({ width: 1280, height: 720 });
  const url = `${server.origin}/pages/login.html`;
  await page.goto(url);
  const tabId = await tabIdOf(serviceWorker, url);
  const popup = await openSender(context, extensionId, 'popup');
  const { sessionId, videoId } = await start(popup, tabId, stepsOnly());
  await page.bringToFront();
  await delay(1000);
  for (const text of ['Silver', ' otter']) {
    await page.locator('#note').click();
    await page.keyboard.type(text);
    await delay(300);
    await page.locator('h1').click();
    await delay(1200);
  }
  const steps = await stopAndRead(popup, sessionId, videoId);
  expect(steps.map((s) => [s['action'], s['value']])).toEqual([['type', 'Silver otter']]);
  const files = await popup.evaluate(async (id) => {
    const dir = await (await (await (await navigator.storage.getDirectory()).getDirectoryHandle('videos')).getDirectoryHandle(id)).getDirectoryHandle('steps');
    const names = [];
    for await (const name of /** @type {any} */ (dir).keys()) names.push(name);
    return names;
  }, videoId);
  expect(files).toEqual([steps[0]?.['shotFile']]);
});

for (const mode of /** @type {const} */ (['tab video', 'steps only'])) {
  test(`${mode}: the step picture never shows Shuttle's pill`, async ({ context, extensionId, serviceWorker }) => {
    test.setTimeout(90_000);
    const page = await context.newPage();
    await page.setViewportSize({ width: 1280, height: 720 });
    const url = `${server.origin}/pages/shot-a.html`;
    await page.goto(url);
    const tabId = await tabIdOf(serviceWorker, url);
    const popup = await openSender(context, extensionId, 'popup');
    const options = mode === 'tab video' ? tabOptions({ captureSteps: true, tabAudio: false }) : stepsOnly();
    const { sessionId, videoId } = await start(popup, tabId, options);
    await page.bringToFront();
    const pill = await pillBox(page);
    await delay(800);
    await page.locator('#ping').click();
    await waitForRec(popup, (r) => (r?.stepCount ?? 0) >= 1, 'one step');
    await delay(1200);
    // The pill is back once the picture is taken.
    expect((await pillBox(page)).width).toBeGreaterThan(40);
    const steps = await stopAndRead(popup, sessionId, videoId);
    const click = steps.find((s) => s.action === 'click');
    expect(click?.shotFile).toBeTruthy();
    const stats = await pictureStats(popup, videoId, `${click?.shotFile}`, {
      rect: pill,
      cssWidth: 1280,
      colors: [PAGE_A],
      save: `pill-${mode.replace(' ', '-')}`,
    });
    console.log(`${mode}: pill at ${JSON.stringify(pill)}, share of page colour there ${stats.near[0]?.toFixed(3)}`);
    expect(stats.near[0]).toBeGreaterThan(0.98);
  });
}

/**
 * A person's click: the button is held down for 0.1 s (the picture is asked for at pointerdown;
 * the link opens its page at click, when the button comes up).
 * @param {Page} page
 * @param {string} selector
 */
async function personClick(page, selector) {
  const box = /** @type {Rect} */ (await page.locator(selector).boundingBox());
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await delay(100);
  await page.mouse.up();
}

/** How long the next page is held back after an instant click (see the link tests). */
const INSTANT_NEXT_PAGE_MS = 400;

const LINK_CASES = /** @type {const} */ ([
  ['steps only', 'person', false],
  ['tab video', 'person', false],
  ['steps only', 'person', true],
  ['tab video', 'person', true],
  ['steps only', 'instant', false],
  ['tab video', 'instant', false],
]);
for (const [mode, how, after] of LINK_CASES) {
  // `after`: the link is clicked 0.7 s after another step (as in the evaluation), while that step is
  // still being stored. `instant`: a synthetic click (button down and up at once, as Playwright
  // clicks): the next page starts loading at once.
  const title = how === 'person'
    ? `${mode}: a click on a link that opens a page keeps a picture of the page it was made on${after ? ', right after another step' : ''}`
    : `${mode}: an instant click on a link keeps a picture of its own page, never one of the next page`;
  test(title, async ({ context, extensionId, serviceWorker }) => {
    test.setTimeout(90_000);
    const page = await context.newPage();
    await page.setViewportSize({ width: 1280, height: 720 });
    const url = `${server.origin}/pages/shot-a.html`;
    await page.goto(url);
    const tabId = await tabIdOf(serviceWorker, url);
    const popup = await openSender(context, extensionId, 'popup');
    const options = mode === 'tab video' ? tabOptions({ captureSteps: true, tabAudio: false }) : stepsOnly();
    const { sessionId, videoId } = await start(popup, tabId, options);
    await page.bringToFront();
    if (how === 'instant') {
      // A real next page needs the network and a render; on a loaded machine the fixture's would be
      // painted within a few ms of the click and could outrun the picture, which is then refused
      // (a picture that might show the next page is never kept). Hold the page back so this checks
      // the picture, not the speed of the machine.
      await page.route(/shot-b\.html$/, async (route) => {
        await delay(INSTANT_NEXT_PAGE_MS);
        await route.continue();
      });
    }
    const pill = await pillBox(page);
    await delay(1000);
    if (after) {
      await personClick(page, '#ping');
      await delay(700);
    }
    if (how === 'person') await personClick(page, '#keys');
    else await page.locator('#keys').click();
    await page.waitForURL(/shot-b\.html$/);
    await delay(2500);
    const steps = await stopAndRead(popup, sessionId, videoId);
    console.log(`steps: ${steps.map((s) => `${s.action} "${s.instruction}" shot=${s.shotFile} noPicture=${s.noPicture}`).join(' | ')}`);
    const click = steps.find((s) => s.action === 'click' && s.target?.name === 'API keys');
    expect(click).toBeTruthy();
    expect(click?.shotFile).toBeTruthy();
    const stats = await pictureStats(popup, videoId, `${click?.shotFile}`, {
      rect: null,
      cssWidth: 1280,
      colors: [PAGE_A, PAGE_B],
      save: `link-${mode.replace(' ', '-')}-${how}${after ? '-after' : ''}`,
    });
    console.log(`${mode}, ${how}: share of page A colour ${stats.near[0]?.toFixed(3)}, page B ${stats.near[1]?.toFixed(3)}`);
    expect(stats.near[0]).toBeGreaterThan(0.8);
    expect(stats.near[1]).toBeLessThan(0.01);
    // Shuttle's pill is not in it (not even blurred).
    const pillArea = await pictureStats(popup, videoId, `${click?.shotFile}`, { rect: pill, cssWidth: 1280, colors: [PAGE_A] });
    console.log(`${mode}, ${how}: page colour where the pill is ${pillArea.near[0]?.toFixed(3)}`);
    expect(pillArea.near[0]).toBeGreaterThan(0.98);
  });
}

for (const mode of /** @type {const} */ (['steps only', 'tab video'])) {
  test(`${mode}: typing a password then an instant click on the submit button: both steps keep a picture of the form, the password blurred`, async ({
    context,
    extensionId,
    serviceWorker,
  }) => {
    test.setTimeout(90_000);
    const page = await context.newPage();
    await page.setViewportSize({ width: 1280, height: 720 });
    const url = `${server.origin}/pages/shot-form.html`;
    await page.goto(url);
    const tabId = await tabIdOf(serviceWorker, url);
    const popup = await openSender(context, extensionId, 'popup');
    const options = mode === 'tab video' ? tabOptions({ captureSteps: true, tabAudio: false }) : stepsOnly();
    const { sessionId, videoId } = await start(popup, tabId, options);
    await page.bringToFront();
    await pillBox(page);
    await delay(1000);
    const pw = /** @type {Rect} */ (await page.locator('#pw').boundingBox());
    await page.locator('#pw').click();
    await page.keyboard.type('Tr0ub4dor&3x-long-secret');
    await delay(700);
    await page.locator('#go').click();
    await page.waitForURL(/shot-b\.html/);
    await delay(2500);
    const steps = await stopAndRead(popup, sessionId, videoId);
    console.log(`steps: ${steps.map((s) => `${s.action} "${s.instruction}" shot=${s.shotFile} noPicture=${s.noPicture}`).join(' | ')}`);
    expect(JSON.stringify(steps)).not.toContain('Tr0ub4dor');
    const typed = steps.find((s) => s.action === 'type');
    const click = steps.find((s) => s.action === 'click' && s.target?.name === 'Sign in');
    for (const [name, step] of /** @type {const} */ ([['type', typed], ['click', click]])) {
      expect(step?.shotFile, name).toBeTruthy();
      const whole = await pictureStats(popup, videoId, `${step?.shotFile}`, { rect: null, cssWidth: 1280, colors: [PAGE_A, PAGE_B], save: `form-${mode.replace(' ', '-')}-${name}` });
      console.log(`${mode} ${name}: page A ${whole.near[0]?.toFixed(3)}, page B ${whole.near[1]?.toFixed(3)}`);
      expect(whole.near[0], name).toBeGreaterThan(0.8);
      expect(whole.near[1], name).toBeLessThan(0.01);
      // The password field is blurred: almost no white field with dark dots left in it.
      const field = await pictureStats(popup, videoId, `${step?.shotFile}`, { rect: { x: pw.x + 6, y: pw.y + 6, width: pw.width - 12, height: pw.height - 12 }, cssWidth: 1280, colors: [[17, 17, 17]] });
      expect(field.near[0], `${name}: dots of the password`).toBeLessThan(0.01);
    }
  });
}
