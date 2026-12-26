// @ts-check
/**
 * Text still being typed when the recording stops (the field was not left, no Enter).
 *
 * The keyboard shortcut: Playwright's keys go to the page and never reach the browser's own
 * shortcuts, so the test dispatches `chrome.commands.onCommand` in the service worker, which runs
 * the extension's real listener. Everything else is what a person does.
 */

import { openExtensionPage } from './driver.js';
import { startFakeServer } from './fake-server.mjs';
import { expect, test } from './fixtures.js';
import { realClick } from './page-harness.js';
import { ask, openSender, recState, tabIdOf, tabOptions, videoRecord, waitForRec } from './recorder-driver.js';
import { delay, pollUntil } from './util.js';

test.use({ extraBrowserArgs: ['--autoplay-policy=no-user-gesture-required'] });

/** @typedef {import('@playwright/test').Page} Page */

const STEPS_ONLY = {
  kind: 'steps', source: null, camera: false, cameraDeviceId: null, mic: false, micDeviceId: null,
  tabAudio: false, captureSteps: true, quality: 'standard', countdown: false, keepHere: false,
};
const VIDEO = tabOptions({ captureSteps: true, tabAudio: false });

/** @type {import('./fake-server.mjs').FakeServer} */
let server;
test.beforeEach(async () => {
  server = await startFakeServer();
});
test.afterEach(async () => {
  await server.stop();
});

/**
 * @param {{ context: import('@playwright/test').BrowserContext, extensionId: string, serviceWorker: import('@playwright/test').Worker }} f
 * @param {Record<string, unknown>} options
 * @param {string} [frameUrl] A page to show in a frame of the recorded page.
 */
async function record({ context, extensionId, serviceWorker }, options, frameUrl) {
  const page = await context.newPage();
  await page.setViewportSize({ width: 1280, height: 720 });
  const url = `${server.origin}/pages/${frameUrl ? 'checkout' : 'login'}.html`;
  await page.goto(url);
  if (frameUrl) {
    await page.locator('#xo').evaluate((el, src) => {
      el.style.height = '600px';
      /** @type {HTMLIFrameElement} */ (el).src = src;
    }, frameUrl);
    await page.frameLocator('#xo').locator('#note').waitFor();
  }
  const tabId = await tabIdOf(serviceWorker, url);
  const popup = await openSender(context, extensionId, 'popup');
  const { sessionId, videoId } = await ask(popup, 'sw', 'sw/rec-start', { options, tabId, streamId: null });
  await waitForRec(popup, (r) => r?.state === 'recording', 'recording');
  await page.bringToFront();
  const pill = await pollUntil(() => page.frames().find((f) => f.url().includes('pill.html')), { message: 'pill' });
  await delay(1200);
  /** @param {string} name */
  const shortcut = (name) =>
    serviceWorker.evaluate((n) => /** @type {any} */ (chrome.commands.onCommand).dispatch(n), name);
  return {
    page,
    popup,
    pill,
    sessionId,
    videoId,
    shortcut,
    async pause() {
      await shortcut('toggle-pause');
      await waitForRec(popup, (r) => r?.state === 'paused', 'paused');
    },
    async resume() {
      await delay(50);
      await shortcut('toggle-pause');
      await waitForRec(popup, (r) => r?.state === 'recording', 'recording');
    },
    /** Stops with the shortcut and reads the steps. */
    async stop() {
      await shortcut('toggle-recording');
      return this.steps();
    },
    /** @returns {Promise<Record<string, any>[]>} */
    async steps() {
      await waitForRec(popup, (r) => r === null, 'idle');
      return popup.evaluate(async (id) => (await import(chrome.runtime.getURL('src/store/db.js'))).getSteps(id), videoId);
    },
  };
}

/** @param {Record<string, any>[]} steps */
const brief = (steps) => steps.map((s) => [s['action'], s['target']?.name, s['value']]);

/**
 * The largest step in brightness along the middle of a field in a stored picture: low when blurred.
 * @param {{ page: Page, popup: Page, videoId: string }} t
 * @param {string} file
 * @param {string|import('@playwright/test').Locator} field
 * @returns {Promise<number>}
 */
async function contrast(t, file, field) {
  const box = /** @type {{ x: number, y: number, width: number, height: number }} */ (await (typeof field === 'string' ? t.page.locator(field) : field).boundingBox());
  return t.popup.evaluate(
    async ({ videoId, file, box }) => {
      const root = await navigator.storage.getDirectory();
      const dir = await (await (await root.getDirectoryHandle('videos')).getDirectoryHandle(videoId)).getDirectoryHandle('steps');
      const bitmap = await createImageBitmap(await (await dir.getFileHandle(file)).getFile());
      const k = bitmap.width / 1280;
      const ctx = /** @type {OffscreenCanvasRenderingContext2D} */ (new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d'));
      ctx.drawImage(bitmap, 0, 0);
      const w = Math.round((box.width - 16) * k);
      const px = ctx.getImageData(Math.round((box.x + 8) * k), Math.round((box.y + box.height / 2) * k), w, 1).data;
      let most = 0;
      for (let x = 1; x < w; x += 1) most = Math.max(most, Math.abs((px[x * 4] ?? 0) - (px[x * 4 - 4] ?? 0)));
      return most;
    },
    { videoId: t.videoId, file: String(file), box },
  );
}

for (const [mode, options] of /** @type {const} */ ([['steps only', STEPS_ONLY], ['video and steps', VIDEO]])) {
  test(`${mode}: the shortcut stops while a field is typed in: its text is a step with a picture`, async ({ context, extensionId, serviceWorker }) => {
    const t = await record({ context, extensionId, serviceWorker }, options);
    await t.page.locator('#note').click();
    await t.page.keyboard.type('Silver otter');
    const steps = await t.stop();
    expect(brief(steps)).toEqual([['type', 'Note', 'Silver otter']]);
    expect(steps[0]?.['shotFile']).toBeTruthy();
    const { durationMs } = /** @type {any} */ (await videoRecord(t.popup, t.videoId));
    expect(Math.max(steps[0]?.['timestampMs'], steps[0]?.['leftMs'], steps[0]?.['shotMs'] ?? 0)).toBeLessThanOrEqual(Math.ceil(durationMs));
  });
}

/** Brings the mouse to a pill control as a hand does, and waits until it holds still there. */
async function aim(/** @type {{ page: Page, pill: import('@playwright/test').Frame }} */ t, /** @type {RegExp} */ name) {
  const at = async () => {
    const b = /** @type {{ x: number, y: number, width: number, height: number }} */ (await t.pill.getByRole('button', { name }).boundingBox());
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  };
  // Shrunk to the dot: it opens under the pointer.
  const body = await t.pill.locator('.b3-pill').boundingBox();
  if (body && !(await t.pill.getByRole('button', { name }).isVisible())) {
    await t.page.mouse.move(body.x + 20, body.y + body.height / 2, { steps: 4 });
    await t.pill.getByRole('button', { name }).waitFor();
  }
  for (let i = 0; i < 2; i += 1) {
    const p = await at();
    await t.page.mouse.move(p.x, p.y, { steps: 4 });
    await delay(300);
  }
  return at();
}

/** A page that takes its time for every frame, so Shuttle's frames stay hidden for longer during a picture. */
const slowDown = (/** @type {Page} */ page) =>
  page.evaluate(() => {
    const burn = () => {
      const end = performance.now() + 80;
      while (performance.now() < end);
      requestAnimationFrame(burn);
    };
    requestAnimationFrame(burn);
  });

/** @param {Page} page @param {number} holdMs */
async function press(page, holdMs) {
  await page.mouse.down();
  if (holdMs) await delay(holdMs);
  await page.mouse.up();
}

for (const [mode, options, name] of /** @type {const} */ ([['steps only', STEPS_ONLY, /^Finish$/], ['video and steps', VIDEO, /^Stop recording/]])) {
  for (const [how, holdMs] of /** @type {const} */ ([['a mouse', 420], ['a touchpad tap', 0]])) {
    test(`${mode}: one click (${how}) on the pill right after typing ends it, and the text is a step with a picture`, async ({ context, extensionId, serviceWorker }) => {
      const t = await record({ context, extensionId, serviceWorker }, options);
      await slowDown(t.page);
      await t.page.locator('#note').click();
      await t.page.keyboard.type('Silver otter');
      await aim(t, name);
      await press(t.page, holdMs);
      const steps = await t.steps();
      expect(brief(steps)).toEqual([['type', 'Note', 'Silver otter']]);
      expect(steps[0]?.['shotFile']).toBeTruthy();
    });
  }
}

test('one click right after typing is enough for every guarded control, each time', async ({ context, extensionId, serviceWorker }) => {
  test.setTimeout(120_000);
  const t = await record({ context, extensionId, serviceWorker }, VIDEO);
  await slowDown(t.page);
  for (let i = 0; i < 6; i += 1) {
    const [name, asks] = /** @type {const} */ ([[/^Delete recording$/, 'Delete this recording?'], [/^Start over$/, 'Start over? This deletes']])[i % 2] ?? [/^$/, ''];
    await t.page.locator('#note').click();
    await t.page.keyboard.type(`word${i} `);
    await aim(t, name);
    await press(t.page, 320 + 40 * (i % 4));
    await expect(t.pill.getByText(asks), `click ${i + 1}`).toBeVisible({ timeout: 2000 });
    await delay(1300);
    await aim(t, /^Keep recording$/);
    await press(t.page, 60);
    await expect(t.pill.getByText(asks)).toHaveCount(0);
  }
  // The confirm button too: this one really deletes.
  await aim(t, /^Delete recording$/);
  await press(t.page, 60);
  await t.page.locator('#note').click();
  await t.page.keyboard.type('last');
  await aim(t, /^Delete$/);
  await press(t.page, 420);
  expect(await t.steps()).toEqual([]);
});

test('private text still typed at the shortcut is hidden as when the field is left', async ({ context, extensionId, serviceWorker }) => {
  const t = await record({ context, extensionId, serviceWorker }, STEPS_ONLY);
  await t.page.locator('#password').click();
  await t.page.keyboard.type('hunter22secret');
  const [step, ...more] = await t.stop();
  expect(more).toEqual([]);
  expect(step).toMatchObject({ action: 'type', value: null, redacted: true, redactedKind: 'password' });
  expect(JSON.stringify(step)).not.toContain('hunter22');
  // In its picture the field is one flat blur: no row of it alternates between dots and paper.
  expect(step?.['shotFile']).toBeTruthy();
  expect(await contrast(t, step?.['shotFile'], '#password')).toBeLessThan(60);
});

test('an email still typed at the shortcut is hidden', async ({ context, extensionId, serviceWorker }) => {
  const t = await record({ context, extensionId, serviceWorker }, STEPS_ONLY);
  await t.page.locator('#note').click();
  await t.page.keyboard.type('ask pat@example.com');
  const steps = await t.stop();
  expect(steps.map((s) => s['action'])).toEqual(['type']);
  expect(JSON.stringify(steps)).not.toContain('pat@example.com');
});

test('typed during a pause: no step at Stop from the pause', async ({ context, extensionId, serviceWorker }) => {
  const t = await record({ context, extensionId, serviceWorker }, STEPS_ONLY);
  await t.page.locator('#note').click();
  await t.pause();
  await t.page.keyboard.type('Off the record');
  expect(brief(await t.stop())).toEqual([]);
});

/** What is done to "Off the record", typed during a pause, before Stop. */
const PAUSED = {
  'typed on': async (/** @type {any} */ t) => {
    await t.resume();
    await t.page.keyboard.type(' and on');
  },
  'field left in the pause, then typed on': async (/** @type {any} */ t) => {
    await t.page.locator('#otp').click();
    await t.resume();
    await t.page.locator('#note').click();
    await t.page.keyboard.press('End');
    await t.page.keyboard.type('x');
  },
  'Enter in the pause, then typed on': async (/** @type {any} */ t) => {
    await t.page.keyboard.press('Enter');
    await t.resume();
    await t.page.keyboard.type(' and on');
  },
  'nothing more typed': async (/** @type {any} */ t) => t.resume(),
  'replaced, then undone': async (/** @type {any} */ t) => {
    await t.resume();
    await t.page.keyboard.press('ControlOrMeta+a');
    await t.page.keyboard.type('y');
    await t.page.keyboard.press('ControlOrMeta+z');
    await t.page.keyboard.press('End');
    await t.page.keyboard.type('z');
  },
};
for (const [how, act] of Object.entries(PAUSED)) {
  for (const end of ['the shortcut', 'leaving the field']) {
    test(`typed during a pause, ${how}, then ${end}: a step without the text, blurred in its picture`, async ({ context, extensionId, serviceWorker }) => {
      const t = await record({ context, extensionId, serviceWorker }, STEPS_ONLY);
      await t.page.locator('#note').click();
      await t.pause();
      await t.page.keyboard.type('Off the record');
      await act(t);
      if (end === 'leaving the field') {
        await t.page.locator('#login').click();
        await delay(1200);
      }
      const steps = await t.stop();
      expect(JSON.stringify(steps)).not.toMatch(/Off|record/);
      expect(steps.length).toBeGreaterThan(0);
      expect(steps[0]).toMatchObject({ action: 'type', value: null, redacted: true, redactedKind: 'private-field' });
      for (const s of steps) {
        expect(s['shotFile']).toBeTruthy();
        expect(await contrast(t, s['shotFile'], '#note')).toBeLessThan(60);
      }
    });
  }
}

test('a field emptied or replaced after the pause is a normal step again', async ({ context, extensionId, serviceWorker }) => {
  const t = await record({ context, extensionId, serviceWorker }, STEPS_ONLY);
  await t.page.locator('#note').click();
  await t.pause();
  await t.page.keyboard.type('Off the record');
  await t.resume();
  await t.page.keyboard.press('ControlOrMeta+a');
  await t.page.keyboard.type('Silver otter');
  const steps = await t.stop();
  expect(brief(steps)).toEqual([['type', 'Note', 'Silver otter']]);
  // The measure of the tests above: text that is not blurred is far over their limit.
  expect(await contrast(t, steps[0]?.['shotFile'], '#note')).toBeGreaterThan(120);
});

test('typed during a pause in a same-origin frame: blurred in the picture of a step in the top page', async ({ context, extensionId, serviceWorker }) => {
  const t = await record({ context, extensionId, serviceWorker }, STEPS_ONLY, `${server.origin}/pages/login.html`);
  // Next to the top page's fields, so both show in the picture.
  await t.page.locator('#xo').evaluate((el) => Object.assign(el.style, { position: 'absolute', left: '640px', top: '0' }));
  const note = t.page.frameLocator('#xo').locator('#note');
  await note.click();
  await t.pause();
  await t.page.keyboard.type('Off the record');
  await t.resume();
  await t.page.locator('#pw').click();
  await delay(1200);
  await t.page.keyboard.type('!');
  const steps = await t.stop();
  expect(steps.map((s) => [s['action'], s['value'] === null])).toEqual([['type', true], ['type', true]]);
  for (const s of steps) expect(await contrast(t, s['shotFile'], note)).toBeLessThan(60);
});

/** @param {Record<string, any>[]} steps */
const hidden = (steps) => steps.map((s) => [s['action'], s['target']?.name, s['value'], s['redactedKind']]);

for (const when of ['during the pause', 'after it']) {
  for (const by of ['the page finished loading', 'the popup put Shuttle back']) {
    test(`typed during a pause before capture ran on the page; ${by} ${when}: hidden and blurred`, async ({ context, extensionId, serviceWorker }) => {
      const t = await record({ context, extensionId, serviceWorker }, STEPS_ONLY);
      const { page } = t;
      const byPopup = by.startsWith('the popup');
      // Without access to all sites Shuttle comes back only when the popup asks for it.
      if (byPopup) await serviceWorker.evaluate(() => void Object.assign(chrome.permissions, { contains: async () => false }));
      /** @type {() => void} */
      let load = () => undefined;
      const loaded = new Promise((resolve) => (load = () => resolve(undefined)));
      await page.route('**/slow.png', async (route) => {
        await loaded;
        await route.fulfill({ status: 404 }).catch(() => undefined);
      });
      await page.addInitScript(() => {
        if (window.top !== window) return;
        document.addEventListener('DOMContentLoaded', () => {
          document.body.append(Object.assign(new Image(), { src: '/slow.png' }));
          const email = document.querySelector('#email');
          if (email) email.insertAdjacentElement('beforebegin', Object.assign(document.createElement('input'), { id: 'pre', title: 'Prefilled', value: 'Team notes' }));
        });
      });
      await t.pause();
      await page.goto(`${server.origin}/pages/login.html?next`, { waitUntil: 'domcontentloaded' });
      await page.locator('#note').click();
      await page.keyboard.type('Off the record');
      const start = async () => {
        load();
        await page.waitForLoadState('load');
        if (byPopup) {
          const tabId = await tabIdOf(serviceWorker, `${server.origin}/pages/login.html`);
          expect((await ask(t.popup, 'sw', 'sw/inject-ui', { tabId }))['injected']).toBe(true);
        }
        await pollUntil(() => page.frames().find((f) => f.url().includes('pill.html')), { message: 'pill' });
        await delay(800);
      };
      if (when === 'after it') {
        await t.resume();
        await start();
      } else {
        await start();
        await t.resume();
      }
      await page.locator('#login').click();
      await delay(1500);
      // Replaced as a whole: a normal step again.
      await page.locator('#note').click();
      await page.keyboard.press('ControlOrMeta+a');
      await page.keyboard.type('Silver otter');
      const steps = (await t.stop()).filter((s) => s['action'] !== 'navigate');
      expect(JSON.stringify(steps)).not.toContain('Off');
      expect(hidden(steps)).toEqual([
        ['type', 'Note', null, 'private-field'],
        ['click', 'Log in', null, null],
        ['type', 'Note', 'Silver otter', null],
      ]);
      for (const s of steps.slice(0, 2)) expect(await contrast(t, s['shotFile'], '#note')).toBeLessThan(60);
    });
  }
}

test('typed during a pause, then another page and Back: what the browser puts back stays hidden and blurred', async ({ context, extensionId, serviceWorker }) => {
  const t = await record({ context, extensionId, serviceWorker }, STEPS_ONLY);
  const { page } = t;
  // Another document each time: with the page kept as it was there is nothing to put back.
  await page.evaluate(() => window.addEventListener('unload', () => undefined));
  await t.pause();
  await page.locator('#note').click();
  await page.keyboard.type('Off the record');
  await t.resume();
  await page.goto(`${server.origin}/pages/bucket.html`);
  await delay(800);
  await page.goBack();
  await pollUntil(() => page.frames().find((f) => f.url().includes('pill.html')), { message: 'pill' });
  await delay(800);
  expect(await page.locator('#note').inputValue()).toBe('Off the record');
  await page.locator('#note').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' more');
  await page.locator('#login').click();
  await delay(1200);
  const steps = (await t.stop()).filter((s) => s['action'] !== 'navigate');
  expect(JSON.stringify(steps)).not.toContain('Off the record');
  expect(hidden(steps).at(-1)).toEqual(['click', 'Log in', null, null]);
  expect(steps.some((s) => s['action'] === 'type' && s['value'] !== null)).toBe(false);
  for (const s of steps.filter((x) => x['action'] === 'type' || x['target']?.name === 'Log in')) expect(await contrast(t, s['shotFile'], '#note')).toBeLessThan(60);
});

test('a second start in the same page: good text stays, text of a pause stays private', async ({ context, extensionId, serviceWorker }) => {
  const t = await record({ context, extensionId, serviceWorker }, STEPS_ONLY);
  const tabId = await tabIdOf(serviceWorker, `${server.origin}/pages/login.html`);
  const again = async () => {
    expect((await ask(t.popup, 'sw', 'sw/inject-ui', { tabId }))['injected']).toBe(true);
    await delay(500);
  };
  await t.pause();
  await again();
  await t.page.locator('#note').click();
  await t.page.keyboard.type('Off the record');
  await t.resume();
  await again();
  await t.page.locator('#login').click();
  await delay(1200);
  await t.page.locator('#note').click();
  await t.page.keyboard.press('ControlOrMeta+a');
  await t.page.keyboard.type('Silver');
  await again();
  await t.page.keyboard.type(' otter');
  const steps = await t.stop();
  expect(hidden(steps)).toEqual([
    ['type', 'Note', null, 'private-field'],
    ['click', 'Log in', null, null],
    ['type', 'Note', 'Silver otter', null],
  ]);
});

test('typed on a page before capture ran on it, long after a pause: a normal step', async ({ context, extensionId, serviceWorker }) => {
  const t = await record({ context, extensionId, serviceWorker }, STEPS_ONLY);
  await t.pause();
  await t.resume();
  await serviceWorker.evaluate(() => void Object.assign(chrome.permissions, { contains: async () => false }));
  await t.page.goto(`${server.origin}/pages/login.html?next`);
  await t.page.locator('#note').click();
  await t.page.keyboard.type('Silver otter');
  const tabId = await tabIdOf(serviceWorker, `${server.origin}/pages/login.html`);
  await ask(t.popup, 'sw', 'sw/inject-ui', { tabId });
  await delay(1000);
  await t.page.locator('#login').click();
  await delay(1000);
  expect(brief((await t.stop()).filter((s) => s['action'] === 'type'))).toEqual([['type', 'Note', 'Silver otter']]);
});

test('half an address at the shortcut is hidden, also in the picture', async ({ context, extensionId, serviceWorker }) => {
  const t = await record({ context, extensionId, serviceWorker }, STEPS_ONLY);
  await t.page.locator('#note').click();
  await t.page.keyboard.type('ask pat.smith@example');
  const steps = await t.stop();
  expect(brief(steps)).toEqual([['type', 'Note', 'ask [hidden]']]);
  expect(await contrast(t, steps[0]?.['shotFile'], '#note')).toBeLessThan(60);
});

test('typed before and after a pause, not during it: one step at Stop', async ({ context, extensionId, serviceWorker }) => {
  const t = await record({ context, extensionId, serviceWorker }, STEPS_ONLY);
  await t.page.locator('#note').click();
  await t.page.keyboard.type('Silver');
  await t.shortcut('toggle-pause');
  await waitForRec(t.popup, (r) => r?.state === 'paused', 'paused');
  await delay(500);
  await t.shortcut('toggle-pause');
  await waitForRec(t.popup, (r) => r?.state === 'recording', 'recording');
  await t.page.keyboard.type(' otter');
  expect(brief(await t.stop())).toEqual([['type', 'Note', 'Silver otter']]);
});

test('no step for a text typed and taken back, and none twice for a field already sent', async ({ context, extensionId, serviceWorker }) => {
  const t = await record({ context, extensionId, serviceWorker }, STEPS_ONLY);
  await t.page.locator('#note').click();
  await t.page.keyboard.type('Silver otter');
  await t.page.locator('#card').click();
  await delay(900);
  await t.page.locator('#note').click();
  await t.page.keyboard.type('x');
  await t.page.keyboard.press('Backspace');
  expect(brief(await t.stop())).toEqual([['type', 'Note', 'Silver otter']]);
});

for (const kind of ['same-origin', 'other-origin']) {
  test(`typing in a frame (${kind}) at the shortcut is a step`, async ({ context, extensionId, serviceWorker }) => {
    const other = await startFakeServer();
    try {
      const origin = kind === 'same-origin' ? server.origin : other.origin;
      const t = await record({ context, extensionId, serviceWorker }, STEPS_ONLY, `${origin}/pages/login.html`);
      await t.page.frameLocator('#xo').locator('#note').click();
      await t.page.keyboard.type('Silver otter');
      const steps = await t.stop();
      expect(brief(steps)).toEqual([['type', 'Note', 'Silver otter']]);
      expect(steps[0]?.['frame']).toHaveLength(1);
    } finally {
      await other.stop();
    }
  });
}

for (const from of ['pill', 'popup']) {
  test(`Stop in the ${from}: one step for the text still typed`, async ({ context, extensionId, serviceWorker }) => {
    const t = await record({ context, extensionId, serviceWorker }, STEPS_ONLY);
    await t.page.locator('#note').click();
    await t.page.keyboard.type('Silver otter');
    if (from === 'pill') {
      const finish = t.pill.getByRole('button', { name: 'Finish' }).filter({ visible: true });
      await realClick(t.page, finish);
      // The press leaves the field, whose step hides Shuttle's frames for its picture; the click
      // guard (contracts 5.3) then sometimes refuses this click. A person clicks again.
      await delay(1500);
      if ((await recState(t.popup))?.['state'] === 'recording') await realClick(t.page, finish);
    } else {
      // The popup's page in a tab of its own: Playwright cannot open the toolbar popup.
      const popup = await openExtensionPage(context, extensionId, 'src/popup/popup.html');
      await popup.getByRole('button', { name: /^(Finish|Stop)/ }).click();
    }
    expect(brief(await t.steps())).toEqual([['type', 'Note', 'Silver otter']]);
  });
}

test('Delete while a field is typed in leaves nothing', async ({ context, extensionId, serviceWorker }) => {
  const t = await record({ context, extensionId, serviceWorker }, STEPS_ONLY);
  await t.page.locator('#note').click();
  await t.page.keyboard.type('Silver otter');
  await ask(t.popup, 'offscreen', 'off/command', { sessionId: t.sessionId, command: 'discard', reason: null });
  expect(await t.steps()).toEqual([]);
  expect(await videoRecord(t.popup, t.videoId)).toBeFalsy();
});

test('a key that a busy page handles only after Stop is not in the step', async ({ context, extensionId, serviceWorker }) => {
  const t = await record({ context, extensionId, serviceWorker }, STEPS_ONLY);
  await t.page.locator('#note').click();
  await t.page.keyboard.type('Silver');
  // The text changes 500 ms after the key; Stop comes in between.
  await t.page.locator('#note').evaluate((el) => {
    el.addEventListener('keydown', () => {
      for (const end = Date.now() + 500; Date.now() < end; );
    }, { once: true });
  });
  const typed = t.page.keyboard.type('A');
  await delay(100);
  const steps = await t.stop();
  await typed;
  expect(await t.page.locator('#note').inputValue()).toBe('SilverA');
  expect(brief(steps)).toEqual([['type', 'Note', 'Silver']]);
  expect(await contrast(t, steps[0]?.['shotFile'], '#note')).toBeLessThan(60);
});

test('Stop does not hang on a page that hangs', async ({ context, extensionId, serviceWorker }) => {
  const t = await record({ context, extensionId, serviceWorker }, STEPS_ONLY);
  await t.page.locator('#note').click();
  await t.page.keyboard.type('Silver otter');
  void t.page.evaluate(() => {
    for (const end = Date.now() + 8000; Date.now() < end; );
  }).catch(() => undefined);
  await delay(200);
  const at = Date.now();
  await t.shortcut('toggle-recording');
  await waitForRec(t.popup, (r) => r === null || r['state'] === 'stopped', 'stopped');
  const took = Date.now() - at;
  console.log(`stopped after ${took} ms`);
  // Without the limit of the page's answer, the recorder gives up only after 2.5 s.
  expect(took).toBeLessThan(2300);
});
