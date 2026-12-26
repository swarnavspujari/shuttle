// @ts-check
/**
 * Test harness for the in-page UI and step capture specs (`e2e/page-*.spec.js`).
 *
 * These are component tests of the page UI (pill, bubble, countdown, control window) and of the
 * DOM side of step capture: they inject `host.js` and `steps.js` with chrome.scripting, send the
 * `page/*` messages, and answer what the frames and the steps script send with a small fake in
 * the service worker that sets `rec` directly, so each UI state can be shown on demand. In this
 * copy only, the real service worker module is replaced by an empty one, so the fake is the only
 * receiver. The real pipeline (service worker, offscreen document, control window as recorder,
 * step screenshots) is covered by `e2e/record-*.spec.js`. Nothing here is added to `src/`.
 *
 * The extension copy gets `host_permissions: ["<all_urls>"]` (the copy only), standing in for
 * the all-pages access the user grants once (contracts.md 3.6).
 */

import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test as base, expect } from '@playwright/test';
import { extensionDir, findServiceWorker, launchExtensionContext } from './fixtures.js';
import { pollUntil } from './util.js';

/** @typedef {import('@playwright/test').BrowserContext} BrowserContext */
/** @typedef {import('@playwright/test').Worker} Worker */
/** @typedef {import('@playwright/test').Page} Page */
/** @typedef {import('@playwright/test').Frame} Frame */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PAGES = path.join(HERE, 'fixtures', 'pages');

export const SESSION_ID = '3f0c2a52-8a51-4c3e-9d7b-0a1b2c3d4e5f';
export const VIDEO_ID = 'v_AAAAAAAAAAAAAAAAAAAAAA';

/**
 * Serves the fixture pages. `{{CROSS_ORIGIN}}` in a page becomes the other server's origin, so
 * an iframe can be cross-origin.
 * @returns {Promise<{ origin: string, crossOrigin: string, close: () => Promise<void> }>}
 */
export async function startPages() {
  /** @type {http.Server[]} */
  const servers = [];
  /** @type {string[]} */
  const origins = [];
  for (const host of ['localhost', '127.0.0.1']) {
    const server = http.createServer(async (req, res) => {
      const name = path.basename(new URL(req.url ?? '/', 'http://x').pathname) || 'bucket.html';
      try {
        let body = await readFile(path.join(PAGES, name), 'utf8');
        body = body.replaceAll('{{CROSS_ORIGIN}}', origins[1] ?? '');
        const type = name.endsWith('.js') ? 'text/javascript' : 'text/html';
        res.writeHead(200, { 'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-store' });
        res.end(body);
      } catch {
        res.writeHead(404);
        res.end();
      }
    });
    await new Promise((resolve) => server.listen(0, host, () => resolve(undefined)));
    const address = /** @type {import('node:net').AddressInfo} */ (server.address());
    servers.push(server);
    origins.push(`http://${host}:${address.port}`);
  }
  return {
    origin: /** @type {string} */ (origins[0]),
    crossOrigin: /** @type {string} */ (origins[1]),
    close: async () => {
      await Promise.all(servers.map((s) => new Promise((r) => s.close(() => r(undefined)))));
    },
  };
}

/** @returns {Promise<string>} A copy of the test build with all-pages access. */
async function buildWithHostAccess() {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'shuttle-e2e-b3-'));
  await cp(extensionDir(), dir, { recursive: true });
  const file = path.join(dir, 'manifest.json');
  const manifest = JSON.parse(await readFile(file, 'utf8'));
  manifest.host_permissions = ['<all_urls>'];
  await writeFile(file, JSON.stringify(manifest, null, 2));
  // The fake below stands in for the service worker: the real one would answer the same messages.
  // The frame <-> host routing (contracts.md 5.3) is the real code from src/sw/ui.js, so the page
  // UI tests exercise it; the fake calls it through `__shuttleFrames`.
  await writeFile(
    path.join(dir, 'src', 'sw', 'service-worker.js'),
    `// e2e component tests: see page-harness.js
import { TARGET, routeCheck } from '../shared/protocol.js';
import { frameHello, frameLayout } from './ui.js';
const env = { extensionId: chrome.runtime.id, swUrl: chrome.runtime.getURL('src/sw/service-worker.js') };
globalThis.__shuttleFrames = { check: (msg, sender) => routeCheck(msg, sender, TARGET.SW, env), frameHello, frameLayout };
`,
  );
  // Chrome's screen picker never answers in a headless browser. In this copy only, the control
  // window gets a stand-in picker when its URL has `e2e-picker=share`, `e2e-picker=cancel` or
  // `e2e-picker=never` (the picker stays open: it never answers, as in a headless browser).
  const recorderHtml = path.join(dir, 'src', 'recorder', 'recorder.html');
  await writeFile(
    path.join(dir, 'src', 'recorder', 'e2e-picker.js'),
    `const mode = new URLSearchParams(location.search).get('e2e-picker');
if (mode) {
  chrome.desktopCapture.chooseDesktopMedia = (sources, callback) => {
    if (mode === 'never') return 1;
    setTimeout(() => callback(mode === 'cancel' ? '' : 'e2e-stream-id', { canRequestAudioTrack: false }), 300);
    return 1;
  };
}
`,
  );
  const html = await readFile(recorderHtml, 'utf8');
  await writeFile(
    recorderHtml,
    html.replace('<script type="module"', '<script src="./e2e-picker.js"></script>\n    <script type="module"'),
  );
  return dir;
}

/**
 * Installs the fake service worker / offscreen behaviour (see the file comment).
 * @param {Worker} sw
 */
async function installFake(sw) {
  await sw.evaluate(() => {
    const g = /** @type {any} */ (globalThis);
    if (g.__b3) return;
    g.__b3 = { messages: [], shots: [], lastShotAt: 0, replyDelayMs: 0 };
    /** @param {any} rec */
    const save = (rec) => chrome.storage.session.set({ rec });
    chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
      g.__b3.messages.push({ msg, url: sender.url ?? '', frameId: sender.frameId ?? null });
      if (msg?.type === 'sw/frame-hello' || msg?.type === 'sw/frame-layout') {
        const real = g.__shuttleFrames;
        const check = real.check(msg, sender);
        if (check === null) return false;
        if (check.ok !== true) {
          sendResponse(check);
          return false;
        }
        const run = msg.type === 'sw/frame-hello' ? real.frameHello(sender) : real.frameLayout(msg, sender);
        run.then(
          (/** @type {any} */ data) => sendResponse({ ok: true, ...data }),
          () => sendResponse({ ok: false, error: { code: 'E_INTERNAL', message: '' } }),
        );
        return true;
      }
      if (msg?.type === 'sw/step-event') {
        const now = Date.now();
        const reuse = now - g.__b3.lastShotAt < 500;
        if (reuse || !sender.tab) {
          g.__b3.shots.push(null);
          sendResponse({ ok: true, accepted: true });
          return false;
        }
        g.__b3.lastShotAt = now;
        const tab = sender.tab;
        // As the service worker does: Shuttle's frames are hidden for the picture (`page/ui-shot`).
        /** @param {boolean} hidden */
        const shotUi = (hidden) =>
          chrome.tabs
            .sendMessage(tab.id ?? -1, { v: 1, target: 'page', type: 'page/ui-shot', sessionId: msg.sessionId, hidden }, { frameId: 0 })
            .catch(() => undefined);
        shotUi(true)
          .then(() => chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' }))
          .then(
            (url) => g.__b3.shots.push(url),
            (e) => g.__b3.shots.push(`error: ${e?.message}`),
          )
          .finally(() => {
            void shotUi(false);
            sendResponse({ ok: true, accepted: true });
          });
        return true;
      }
      if (msg?.type === 'off/countdown-done' && sender.tab) {
        // What the recording's first frame would show.
        chrome.tabs
          .captureVisibleTab(sender.tab.windowId, { format: 'png' })
          .then((url) => g.__b3.shots.push(url), () => g.__b3.shots.push('error'))
          .finally(() => sendResponse({ ok: true }));
        return true;
      }
      if (msg?.type === 'sw/rec-start') {
        sendResponse({ ok: true, sessionId: g.__b3.sessionId ?? '', videoId: 'v_AAAAAAAAAAAAAAAAAAAAAA' });
        return false;
      }
      if (msg?.type === 'off/command') {
        chrome.storage.session.get('rec').then(async (/** @type {any} */ { rec }) => {
          if (!rec) return sendResponse({ ok: false, error: { code: 'E_NOT_RECORDING', message: '' } });
          const t = Date.now();
          const elapsed = rec.activeMs + (rec.state === 'recording' ? t - rec.clockAt : 0);
          const c = msg.command;
          if (c === 'pause') Object.assign(rec, { state: 'paused', activeMs: elapsed, clockAt: t });
          if (c === 'resume') Object.assign(rec, { state: 'recording', clockAt: t });
          if (c === 'mute') rec.micMuted = true;
          if (c === 'unmute') rec.micMuted = false;
          if (c === 'camera-hide') rec.cameraHidden = true;
          if (c === 'camera-show') rec.cameraHidden = false;
          if (c === 'stop') Object.assign(rec, { state: 'stopped', stopReason: msg.reason });
          if (c === 'restart') Object.assign(rec, { state: 'countdown', activeMs: 0, clockAt: t });
          await save(c === 'discard' ? null : rec);
          if ((c === 'camera-hide' || c === 'camera-show') && rec.tabId !== null) {
            await chrome.tabs
              .sendMessage(
                rec.tabId,
                {
                  v: 1,
                  target: 'page',
                  type: 'page/ui-update',
                  sessionId: rec.sessionId,
                  cameraHidden: rec.cameraHidden,
                  collapsed: null,
                },
                { frameId: 0 },
              )
              .catch(() => undefined);
          }
          sendResponse({ ok: true, state: rec });
        });
        return true;
      }
      sendResponse({ ok: true });
      return false;
    });
  });
}

/**
 * @typedef {Object} Harness
 * @property {BrowserContext} context
 * @property {Worker} sw
 * @property {string} extensionId
 * @property {string} origin
 * @property {string} crossOrigin
 */

/** @type {import('@playwright/test').TestType<import('@playwright/test').PlaywrightTestArgs & import('@playwright/test').PlaywrightTestOptions & { h: Harness }, import('@playwright/test').PlaywrightWorkerArgs & import('@playwright/test').PlaywrightWorkerOptions>} */
export const test = /** @type {any} */ (
  base.extend(
    /** @type {any} */ ({
      h: async (/** @type {any} */ {}, /** @type {(h: Harness) => Promise<void>} */ use) => {
        const dir = await buildWithHostAccess();
        const pages = await startPages();
        const { context, profileDir } = await launchExtensionContext({
          extensionDir: dir,
          extraArgs: [
            '--use-fake-device-for-media-stream',
            '--use-fake-ui-for-media-stream',
            '--auto-select-desktop-capture-source=Entire screen',
          ],
        });
        try {
          const sw = await findServiceWorker(context);
          await installFake(sw);
          const extensionId = new URL(sw.url()).host;
          await use({ context, sw, extensionId, origin: pages.origin, crossOrigin: pages.crossOrigin });
        } finally {
          await context.close();
          await pages.close();
          await rm(profileDir, { recursive: true, force: true }).catch(() => undefined);
          await rm(dir, { recursive: true, force: true }).catch(() => undefined);
        }
      },
      // The default page would start Playwright's own browser; this one is in the extension's.
      page: async (
        /** @type {{ h: Harness }} */ { h },
        /** @type {(p: Page) => Promise<void>} */ use,
      ) => {
        const page = await h.context.newPage();
        await page.setViewportSize({ width: 1280, height: 720 });
        await use(page);
      },
    }),
  )
);
export { expect };

/**
 * @param {Worker} sw
 * @param {string} url
 * @returns {Promise<number>}
 */
export async function tabIdOf(sw, url) {
  return pollUntil(
    () =>
      sw.evaluate(async (u) => {
        const tabs = await chrome.tabs.query({});
        return tabs.find((t) => t.url === u)?.id ?? null;
      }, url),
    { message: `tab for ${url}` },
  );
}

/**
 * A `RecState` for the fake (contracts.md 3.2).
 * @param {Partial<import('../src/shared/types.js').RecState>} [over]
 * @returns {import('../src/shared/types.js').RecState}
 */
export function recState(over = {}) {
  const now = Date.now();
  return {
    sessionId: SESSION_ID,
    videoId: VIDEO_ID,
    kind: 'video',
    source: 'tab',
    state: 'recording',
    tabId: null,
    windowId: null,
    startedAt: now - 134_000,
    activeMs: 134_000,
    clockAt: now,
    limitMs: 7_200_000,
    micOn: true,
    micMuted: false,
    cameraOn: true,
    cameraHidden: false,
    captureSteps: true,
    stepCount: 6,
    server: 'sending',
    link: null,
    stopReason: null,
    warning: null,
    ...over,
  };
}

/**
 * @param {Worker} sw
 * @param {import('../src/shared/types.js').RecState|null} rec
 */
export async function setRec(sw, rec) {
  await sw.evaluate(async (r) => {
    /** @type {any} */ (globalThis).__b3.sessionId = r?.sessionId ?? null;
    await chrome.storage.session.set({ rec: r });
  }, rec);
}

/**
 * Injects the page scripts the way the service worker does.
 * @param {Worker} sw
 * @param {number} tabId
 * @param {{ host?: boolean, steps?: boolean }} which
 */
export async function inject(sw, tabId, which) {
  await sw.evaluate(
    async ({ tabId: id, host, steps }) => {
      if (host) {
        await chrome.scripting.executeScript({ target: { tabId: id }, files: ['src/page/host.js'] });
      }
      if (steps) {
        await chrome.scripting.executeScript({
          target: { tabId: id, allFrames: true },
          files: ['src/page/steps.js'],
        });
      }
    },
    { tabId, host: which.host ?? false, steps: which.steps ?? false },
  );
}

/**
 * Sends a `page/*` message from the service worker.
 * @param {Worker} sw
 * @param {number} tabId
 * @param {string} type
 * @param {Record<string, unknown>} fields
 * @param {number|undefined} [frameId] Undefined: every frame.
 */
export async function sendPage(sw, tabId, type, fields, frameId = 0) {
  return sw.evaluate(
    async ({ tabId: id, type: t, fields: f, frameId: fid }) => {
      const msg = { ...f, v: 1, target: 'page', type: t };
      if (fid === null) {
        const frames = (await chrome.webNavigation?.getAllFrames?.({ tabId: id })) ?? null;
        if (!frames) return chrome.tabs.sendMessage(id, msg);
        return Promise.all(
          frames.map((fr) => chrome.tabs.sendMessage(id, msg, { frameId: fr.frameId })),
        );
      }
      return chrome.tabs.sendMessage(id, msg, { frameId: fid });
    },
    { tabId, type, fields, frameId: frameId === undefined ? null : frameId },
  );
}

/**
 * Starts step capture in every frame (the service worker sends `page/steps-start` to each).
 * @param {Worker} sw
 * @param {Page} page
 * @param {number} tabId
 * @param {{ hideEmails?: boolean, words?: string[] }} [o]
 */
export async function startSteps(sw, page, tabId, o = {}) {
  const fields = { sessionId: SESSION_ID, hideEmails: o.hideEmails ?? true, words: o.words ?? [], pauses: [] };
  // Without webNavigation, the frames are reached one by one through their ids from Playwright.
  await sw.evaluate(
    async ({ tabId: id, fields: f }) => {
      const msg = { ...f, v: 1, target: 'page', type: 'page/steps-start' };
      const results = await chrome.scripting.executeScript({
        target: { tabId: id, allFrames: true },
        func: () => true,
      });
      // Shuttle's own extension frames have no steps script; they do not answer.
      await Promise.all(
        results.map((r) =>
          chrome.tabs.sendMessage(id, msg, { frameId: r.frameId }).catch(() => undefined),
        ),
      );
    },
    { tabId, fields },
  );
  void page;
}

/**
 * @param {Worker} sw
 * @returns {Promise<any[]>} Messages the fake received, oldest first.
 */
export async function messages(sw) {
  return sw.evaluate(() => /** @type {any} */ (globalThis).__b3.messages);
}

/**
 * @param {Worker} sw
 * @returns {Promise<any[]>} Step events, oldest first.
 */
export async function stepEvents(sw) {
  const all = await messages(sw);
  return all.filter((m) => m.msg?.type === 'sw/step-event').map((m) => m.msg.event);
}

/**
 * @param {Worker} sw
 * @param {string} type
 * @returns {Promise<any[]>}
 */
export async function messagesOfType(sw, type) {
  const all = await messages(sw);
  return all.filter((m) => m.msg?.type === type).map((m) => m.msg);
}

/**
 * Waits for a frame of the extension in the page.
 * @param {Page} page
 * @param {'pill'|'bubble'|'countdown'} name
 * @returns {Promise<Frame>}
 */
export async function extFrame(page, name) {
  return pollUntil(
    () => page.frames().find((f) => f.url().includes(`/src/page/frames/${name}.html`)) ?? null,
    { message: `${name} frame` },
  );
}

/**
 * The page-space box of an extension frame's iframe (inside the closed shadow root).
 * @param {Frame} frame
 */
export async function frameBox(frame) {
  const el = await frame.frameElement();
  return el.boundingBox();
}

/**
 * Mounts the in-page UI for a recording session on `page`.
 * @param {Harness} h
 * @param {Page} page
 * @param {{ rec?: Partial<import('../src/shared/types.js').RecState>, countdown?: boolean, pill?: boolean, bubble?: boolean, kind?: 'video'|'steps', steps?: boolean }} [o]
 */
export async function mountUi(h, page, o = {}) {
  const tabId = await tabIdOf(h.sw, page.url());
  await setRec(h.sw, recState({ tabId, ...(o.rec ?? {}) }));
  await inject(h.sw, tabId, { host: true, steps: o.steps ?? false });
  await sendPage(h.sw, tabId, 'page/ui-mount', {
    sessionId: SESSION_ID,
    kind: o.kind ?? 'video',
    countdown: o.countdown ?? false,
    pill: o.pill ?? true,
    bubble: o.bubble ?? true,
  });
  return tabId;
}

/**
 * Reads pixels of the last step screenshot the fake took (decoded in the service worker, where
 * a data: URL cannot be fetched).
 * @param {Worker} sw
 * @param {{ x: number, y: number, width: number, height: number }[]} rects In image px.
 * @returns {Promise<{ width: number, height: number, regions: number[][] }>} RGBA per rect.
 */
export async function lastShotPixels(sw, rects) {
  // The fake takes the picture after the page host has hidden Shuttle's frames: wait for it.
  await pollUntil(
    () => sw.evaluate(() => /** @type {any} */ (globalThis).__b3.shots.some((/** @type {unknown} */ s) => typeof s === 'string' && s.startsWith('data:'))),
    { message: 'a step screenshot' },
  );
  return sw.evaluate(async (list) => {
    const shots = /** @type {any} */ (globalThis).__b3.shots.filter(
      (/** @type {unknown} */ s) => typeof s === 'string' && s.startsWith('data:'),
    );
    const url = /** @type {string} */ (shots.at(-1));
    const bytes = Uint8Array.from(atob(url.slice(url.indexOf(',') + 1)), (c) => c.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = /** @type {OffscreenCanvasRenderingContext2D} */ (canvas.getContext('2d'));
    ctx.drawImage(bitmap, 0, 0);
    return {
      width: bitmap.width,
      height: bitmap.height,
      regions: list.map((r) =>
        Array.from(ctx.getImageData(Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)).data),
      ),
    };
  }, rects);
}

/**
 * Clicks an element inside one of Shuttle's frames with the real mouse. (Playwright's own click
 * checks the hit target through the page, which cannot see into the closed shadow root.)
 * @param {Page} page
 * @param {import('@playwright/test').Locator} locator
 */
export async function realClick(page, locator) {
  await locator.waitFor();
  // The frames resize as the pointer comes in; wait until the box holds still.
  /** @type {string} */
  let last = '';
  const box = await pollUntil(
    async () => {
      const b = await locator.boundingBox();
      const now = JSON.stringify(b);
      const stable = b !== null && now === last;
      last = now;
      return stable ? b : null;
    },
    { message: 'a still box', intervalMs: 120 },
  );
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.waitForTimeout(150);
  const settled = (await locator.boundingBox()) ?? box;
  await page.mouse.click(settled.x + settled.width / 2, settled.y + settled.height / 2);
}
