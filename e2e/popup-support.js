// @ts-check
/**
 * Support for the B4 specs (popup, setup, options, welcome, a11y).
 *
 * Chrome APIs that need a person (tabs of other windows, the permission prompt, the service
 * worker's replies) are replaced by `stubExtensionApis`, an init script that runs before the page.
 */

import { test as base, expect } from '@playwright/test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { buildExtension } from './build-extension.mjs';
import { launchExtensionContext } from './fixtures.js';

export { expect };

/** @typedef {import('@playwright/test').BrowserContext} BrowserContext */
/** @typedef {import('@playwright/test').Page} Page */

/** @returns {Promise<string>} A test copy of the extension (the folder). */
export async function buildB4Extension() {
  const { dir } = await buildExtension({ outDir: path.join(os.tmpdir(), `shuttle-b4-${process.pid}-${Date.now()}`), allSites: false });
  return dir;
}

/**
 * @typedef {object} B4Fixtures
 * @property {string[]} extraBrowserArgs
 * @property {BrowserContext} context
 * @property {string} extensionId
 */

export const test = /** @type {import('@playwright/test').TestType<import('@playwright/test').PlaywrightTestArgs & import('@playwright/test').PlaywrightTestOptions & B4Fixtures, import('@playwright/test').PlaywrightWorkerArgs & import('@playwright/test').PlaywrightWorkerOptions & { extDir: string }>} */ (
  /** @type {unknown} */ (
    base.extend(
      /** @type {any} */ ({
        extDir: [
          async (/** @type {any} */ {}, /** @type {(dir: string) => Promise<void>} */ use) => {
            const dir = await buildB4Extension();
            await use(dir);
            await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
          },
          { scope: 'worker' },
        ],
        extraBrowserArgs: [
          ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
          { option: true },
        ],
        context: async (
          /** @type {{ extDir: string, extraBrowserArgs: string[] }} */ { extDir, extraBrowserArgs },
          /** @type {(c: BrowserContext) => Promise<void>} */ use,
        ) => {
          const { context, profileDir } = await launchExtensionContext({ extensionDir: extDir, extraArgs: extraBrowserArgs });
          try {
            await use(context);
          } finally {
            await context.close();
            await fs.rm(profileDir, { recursive: true, force: true }).catch(() => undefined);
          }
        },
        extensionId: async (/** @type {{ context: BrowserContext }} */ { context }, /** @type {(id: string) => Promise<void>} */ use) => {
          let [worker] = context.serviceWorkers();
          worker ??= await context.waitForEvent('serviceworker');
          await use(new URL(worker.url()).host);
        },
      }),
    )
  )
);

/**
 * @typedef {object} StubOptions
 * @property {{ id?: number, title?: string, url?: string }|null} [tab] The active tab. Default: a normal page.
 * @property {'granted'|'prompt'|'denied'} [mic]
 * @property {'granted'|'prompt'|'denied'} [camera]
 * @property {boolean} [allSites] `<all_urls>` already granted.
 * @property {boolean} [injected] What `sw/inject-ui` answers.
 * @property {boolean} [shot] Answer `captureVisibleTab` with a drawn page (default true).
 * @property {unknown} [rec] A RecState the stub `chrome.storage.session` returns for `rec`.
 */

/**
 * Replaces the Chrome APIs that need a person. Everything the page sends to the service worker is
 * kept in `window.__b4.sent`, and every permission request in `window.__b4.requests`.
 * @param {Page} page
 * @param {StubOptions} [options]
 */
export async function stubExtensionApis(page, options = {}) {
  await page.addInitScript((o) => {
    const w = /** @type {any} */ (window);
    w.__b4 = { sent: [], requests: [], closed: false };
    const tab = o.tab === null ? null : { id: 7, windowId: 1, title: 'Northwind Admin – Payments', url: 'https://dashboard.example.com/payments', ...(o.tab ?? {}) };
    const real = /** @type {any} */ (globalThis).chrome;
    real.tabs.query = async () => (tab ? [tab] : []);
    real.tabs.create = async (/** @type {any} */ p) => {
      w.__b4.created = (w.__b4.created ?? []).concat(p.url);
      return { id: 99 };
    };
    real.commands.getAll = async () => [
      { name: 'toggle-recording', shortcut: 'Alt+Shift+R' },
      { name: 'toggle-pause', shortcut: 'Alt+Shift+P' },
    ];
    const granted = { value: o.allSites === true };
    real.permissions.contains = async () => granted.value;
    real.permissions.request = async (/** @type {any} */ p) => {
      w.__b4.requests.push(p);
      granted.value = true;
      return true;
    };
    real.runtime.sendMessage = async (/** @type {any} */ m) => {
      w.__b4.sent.push(m);
      if (m.type === 'sw/inject-ui') return { ok: true, injected: o.injected === true };
      return { ok: true, sessionId: 's', videoId: 'v' };
    };
    window.close = () => {
      w.__b4.closed = true;
    };
    if (o.shot !== false) {
      real.tabs.captureVisibleTab = async () => {
        const c = document.createElement('canvas');
        c.width = 640;
        c.height = 360;
        const g = /** @type {CanvasRenderingContext2D} */ (c.getContext('2d'));
        g.fillStyle = '#f6f8fb';
        g.fillRect(0, 0, 640, 360);
        g.fillStyle = '#ffffff';
        g.fillRect(0, 0, 150, 360);
        g.fillStyle = '#635bff';
        g.fillRect(16, 18, 96, 14);
        g.fillStyle = '#d6dbe4';
        for (let i = 0; i < 6; i++) g.fillRect(16, 64 + i * 30, 100 - (i % 3) * 14, 10);
        g.fillStyle = '#1a1f36';
        g.font = '600 22px system-ui, sans-serif';
        g.fillText('Payments', 178, 52);
        g.fillStyle = '#ffffff';
        for (let i = 0; i < 3; i++) g.fillRect(178 + i * 142, 76, 130, 78);
        g.fillStyle = '#e3e8ee';
        for (let r = 0; r < 5; r++) g.fillRect(178, 184 + r * 34, 420, 22);
        g.fillStyle = '#635bff';
        g.fillRect(190, 100, 60, 12);
        g.fillRect(332, 100, 44, 12);
        g.fillRect(474, 100, 72, 12);
        return c.toDataURL('image/jpeg', 0.6);
      };
    } else {
      real.tabs.captureVisibleTab = async () => {
        throw new Error('not allowed');
      };
    }
    const query = navigator.permissions.query.bind(navigator.permissions);
    navigator.permissions.query = async (/** @type {any} */ d) => {
      if (d.name === 'microphone' && o.mic) return /** @type {any} */ ({ state: o.mic, addEventListener() {} });
      if (d.name === 'camera' && o.camera) return /** @type {any} */ ({ state: o.camera, addEventListener() {} });
      return query(d);
    };
    if (o.rec) {
      const get = real.storage.session.get.bind(real.storage.session);
      real.storage.session.get = async (/** @type {any} */ keys) => {
        const result = await get(keys);
        if (keys === 'rec' || (Array.isArray(keys) && keys.includes('rec'))) result.rec = o.rec;
        return result;
      };
    }
  }, options);
}

/**
 * @param {Page} page
 * @returns {Promise<any[]>} The messages the page sent to the service worker.
 */
export function sentMessages(page) {
  return page.evaluate(() => /** @type {any} */ (window).__b4.sent);
}

/**
 * Sets values in `chrome.storage.local` through the service worker.
 * @param {BrowserContext} context
 * @param {Record<string, unknown>} values
 */
export async function seedLocal(context, values) {
  let [worker] = context.serviceWorkers();
  worker ??= await context.waitForEvent('serviceworker');
  await worker.evaluate((v) => chrome.storage.local.set(v), /** @type {any} */ (values));
}

/** The app 360 px wide, as the popup is. */
export const POPUP_VIEWPORT = { width: 360, height: 640 };

/**
 * Opens an extension page with the stubs in place.
 * @param {BrowserContext} context
 * @param {string} extensionId
 * @param {string} file Extension-relative path, for example `src/popup/popup.html`.
 * @param {{ stub?: StubOptions, seed?: Record<string, unknown>, scheme?: 'light'|'dark', size?: { width: number, height: number }, reducedMotion?: boolean }} [o]
 * @returns {Promise<Page>}
 */
export async function openPage(context, extensionId, file, o = {}) {
  if (o.seed) await seedLocal(context, o.seed);
  const page = await context.newPage();
  await page.emulateMedia({ colorScheme: o.scheme ?? 'light', reducedMotion: o.reducedMotion ? 'reduce' : 'no-preference' });
  await page.setViewportSize(o.size ?? (file.includes('popup') ? POPUP_VIEWPORT : { width: 1000, height: 900 }));
  await stubExtensionApis(page, { mic: 'granted', camera: 'granted', ...(o.stub ?? {}) });
  await page.goto(`chrome-extension://${extensionId}/${file}`);
  return page;
}

/** The server a test setup pretends to be connected to. */
export const SERVER_SEED = { server: { origin: 'https://shuttle.acme.workers.dev', connectedAt: 1 } };

/** The owner key the specs type (the shape the real client checks: shk_ and 43 characters). */
export const OWNER_KEY = `shk_${'8f2c1d9a7b6e4f3a9c0d'.repeat(3).slice(0, 43)}`;

/** The address the setup specs connect to. */
export const SERVER_ADDRESS = 'https://shuttle.acme.workers.dev';

/**
 * @typedef {object} ServerPlan What the pretend server at an address does.
 * @property {'E_SERVER_UNREACHABLE'|'E_SERVER_NOT_SHUTTLE'|'E_SERVER_VERSION'|'E_SERVER_AUTH'|'E_SERVER_RATE_LIMITED'} [code]
 *   The failure it answers with; none: it works.
 * @property {number} [delayMs] How long it takes to answer.
 * @property {number} [bytes] Bytes used, as `/api/me` reports.
 */

/**
 * Makes `origin` answer like a Shuttle server for the real `src/net` client (health and me
 * only), by routing the context's requests. Returns the paths that were asked.
 * @param {BrowserContext} context
 * @param {ServerPlan} [plan]
 * @param {string} [origin]
 * @returns {Promise<string[]>}
 */
export async function routeServer(context, plan = {}, origin = SERVER_ADDRESS) {
  /** @type {string[]} */
  const asked = [];
  const cors = {
    'access-control-allow-origin': '*',
    'access-control-allow-headers': 'authorization, content-type, accept',
    'access-control-allow-methods': 'GET, POST, PATCH, PUT, DELETE, OPTIONS',
  };
  await context.route(`${origin}/**`, async (route) => {
    const req = route.request();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const { pathname } = new URL(req.url());
    asked.push(pathname);
    if (plan.delayMs) await new Promise((r) => setTimeout(r, plan.delayMs));
    /** @param {number} status @param {string} body @param {Record<string, string>} [extra] */
    const send = (status, body, extra = {}) => route.fulfill({ status, body, headers: { ...cors, 'content-type': 'application/json', ...extra } });
    if (plan.code === 'E_SERVER_UNREACHABLE') return route.abort('connectionrefused');
    if (pathname === '/api/health') {
      if (plan.code === 'E_SERVER_NOT_SHUTTLE') return send(200, '<!doctype html><title>Welcome</title>', { 'content-type': 'text/html' });
      if (plan.code === 'E_SERVER_VERSION') return send(404, JSON.stringify({ error: { code: 'E_NOT_FOUND', message: 'Not found' } }));
      return send(200, JSON.stringify({ name: 'shuttle', version: '0.1.0', apiVersion: 1 }));
    }
    if (pathname === '/api/me') {
      if (plan.code === 'E_SERVER_AUTH') return send(401, JSON.stringify({ error: { code: 'E_AUTH', message: 'No' } }));
      if (plan.code === 'E_SERVER_RATE_LIMITED') {
        return send(429, JSON.stringify({ error: { code: 'E_RATE_LIMITED', message: 'Slow down' } }), { 'retry-after': '3600' });
      }
      return send(200, JSON.stringify({
        apiVersion: 1,
        usage: { bytes: plan.bytes ?? 0, videos: 0, capBytes: 9_000_000_000, maxVideoBytes: 4_000_000_000 },
        ai: { secondsToday: 0, dailySeconds: 10_800, resetAt: new Date(Date.now() + 86_400_000).toISOString() },
        limits: { partSize: 8_388_608, maxDurationMs: 7_200_000 },
      }));
    }
    return send(404, JSON.stringify({ error: { code: 'E_NOT_FOUND', message: 'Not found' } }));
  });
  return asked;
}

/**
 * Puts video records into the extension's IndexedDB (what the recorder leaves behind), through a
 * page of the extension.
 * @param {BrowserContext} context
 * @param {string} extensionId
 * @param {Record<string, any>[]} records
 */
export async function seedVideoRecords(context, extensionId, records) {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/manifest.json`);
  await page.evaluate(async ({ id, list }) => {
    const { openDb } = await import(`chrome-extension://${id}/src/store/db.js`);
    const db = await openDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction('videos', 'readwrite');
      for (const rec of list) tx.objectStore('videos').put(rec);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  }, { id: extensionId, list: records });
  await page.close();
}
