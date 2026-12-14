// @ts-check
/**
 * Accessibility of the pages of B4 (S-18 AC1, AC3, AC4, AC5): axe finds no serious or critical
 * violation, text meets 4.5:1 (3:1 large), every focused control shows a 2 px ring, and with
 * reduced motion no animation or transition runs longer than 0.01 s. Light and dark.
 */

import { axeViolations, contrastFailures, focusRingFailures } from './popup-checks.js';
import { SERVER_SEED, expect, openPage, routeServer, test } from './popup-support.js';

const now = Date.now();
const REC = {
  sessionId: '11111111-1111-4111-8111-111111111111', videoId: 'v_AAAAAAAAAAAAAAAAAAAAAA', kind: 'video', source: 'tab',
  state: 'recording', tabId: 7, windowId: 1, startedAt: now - 5000, activeMs: 5000, clockAt: now, limitMs: 7_200_000,
  micOn: true, micMuted: false, cameraOn: true, cameraHidden: false, captureSteps: true, stepCount: 3,
  server: 'offline', link: null, stopReason: null, warning: null,
};

/** @typedef {{ name: string, file: string, stub?: any, seed?: Record<string, unknown>, server?: import('./popup-support.js').ServerPlan, act?: (p: import('@playwright/test').Page) => Promise<void>, ready: string }} Case */

/** @type {Case[]} */
const CASES = [
  { name: 'popup ready', file: 'src/popup/popup.html', seed: SERVER_SEED, ready: '#pop-record' },
  { name: 'popup first run', file: 'src/popup/popup.html', stub: { mic: 'prompt', camera: 'prompt' }, ready: '#pop-record' },
  { name: 'popup blocked microphone', file: 'src/popup/popup.html', stub: { mic: 'denied', camera: 'denied' }, ready: '#pop-record' },
  { name: 'popup screen', file: 'src/popup/popup.html', seed: { settings: { version: 1, source: 'screen', captureSteps: true } }, ready: '#pop-record' },
  { name: 'popup camera only', file: 'src/popup/popup.html', seed: { settings: { version: 1, source: 'camera' } }, ready: '#pop-record' },
  { name: 'popup restricted page', file: 'src/popup/popup.html', stub: { tab: { url: 'chrome://settings/' } }, ready: '#pop-record' },
  { name: 'popup notices', file: 'src/popup/popup.html', seed: { ...SERVER_SEED, serverStatus: { ok: false, code: 'E_SERVER_AUTH', usage: null, checkedAt: 1 } }, ready: '#pop-record' },
  { name: 'popup one-time ask', file: 'src/popup/popup.html', seed: SERVER_SEED, ready: '#pop-record', act: async (p) => { await p.locator('#pop-record').click(); await p.getByRole('heading', { name: 'Keep your camera and controls with you' }).waitFor(); } },
  { name: 'popup recording', file: 'src/popup/popup.html', stub: { rec: REC }, ready: '.pop-rec' },
  { name: 'popup paused offline', file: 'src/popup/popup.html', stub: { rec: { ...REC, state: 'paused' } }, ready: '.pop-rec' },
  { name: 'setup empty', file: 'src/setup/setup.html', ready: '#setup-address' },
  { name: 'setup wrong key', file: 'src/setup/setup.html', server: { code: 'E_SERVER_AUTH' }, ready: '#setup-address', act: async (p) => { await p.fill('#setup-address', 'https://a.example'); await p.fill('#setup-key', 'k'); await p.getByRole('button', { name: 'Connect', exact: true }).click(); await p.locator('#setup-key-error:not([hidden])').waitFor(); } },
  { name: 'setup connected', file: 'src/setup/setup.html', seed: { server: { origin: 'https://shuttle.acme.workers.dev', connectedAt: 1 } }, ready: '.setup-ok' },
  { name: 'options', file: 'src/options/options.html', seed: SERVER_SEED, ready: '.opt-group' },
  { name: 'welcome', file: 'src/welcome/welcome.html', stub: { mic: 'prompt', camera: 'prompt' }, ready: '#allow' },
  { name: 'welcome allowed', file: 'src/welcome/welcome.html', stub: { mic: 'granted', camera: 'granted' }, ready: '.wel-live' },
  { name: 'welcome blocked', file: 'src/welcome/welcome.html', stub: { mic: 'denied', camera: 'denied' }, ready: '#blocked' },
];

for (const scheme of /** @type {const} */ (['light', 'dark'])) {
  for (const c of CASES) {
    test(`${c.name} (${scheme}): axe, contrast and focus rings`, async ({ context, extensionId }) => {
      if (c.server) await routeServer(context, c.server, 'https://a.example');
      const page = await openPage(context, extensionId, c.file, { stub: c.stub, seed: c.seed, scheme });
      await page.locator(c.ready).first().waitFor();
      await c.act?.(page);
      await page.waitForTimeout(300);
      expect(await axeViolations(page), 'axe').toEqual([]);
      expect(await contrastFailures(page), 'contrast').toEqual([]);
      expect(await focusRingFailures(page), 'focus ring').toEqual([]);
    });
  }
}

test('S-18 AC5: with reduced motion nothing animates for longer than 0.01 s', async ({ context, extensionId }) => {
  for (const c of CASES.filter((x) => ['popup ready', 'popup recording', 'setup connected', 'options', 'welcome allowed'].includes(x.name))) {
    const page = await openPage(context, extensionId, c.file, { stub: c.stub, seed: c.seed, reducedMotion: true });
    await page.locator(c.ready).first().waitFor();
    const slow = await page.evaluate(() => {
      /** @type {string[]} */
      const bad = [];
      for (const el of document.querySelectorAll('*')) {
        for (const pseudo of [null, '::before', '::after']) {
          const s = getComputedStyle(el, pseudo);
          const seconds = (/** @type {string} */ list) => list.split(',').map((x) => parseFloat(x) * (x.trim().endsWith('ms') ? 0.001 : 1));
          const running = s.animationName !== 'none' && seconds(s.animationDuration).some((d) => d > 0.01);
          const transition = seconds(s.transitionDuration).some((d) => d > 0.01);
          if (running || transition) bad.push(`${el.tagName}.${el.className}${pseudo ?? ''}`);
        }
      }
      return bad;
    });
    expect(slow, c.name).toEqual([]);
    await page.close();
  }
});

test('S-18 AC3: every icon button has an accessible name', async ({ context, extensionId }) => {
  for (const c of CASES.filter((x) => ['popup ready', 'setup empty', 'options'].includes(x.name))) {
    const page = await openPage(context, extensionId, c.file, { stub: c.stub, seed: c.seed });
    await page.locator(c.ready).first().waitFor();
    const unnamed = await page.evaluate(() =>
      [...document.querySelectorAll('.n-iconbtn')].filter((b) => !(b.getAttribute('aria-label') || '').trim()).length,
    );
    expect(unnamed, c.name).toBe(0);
    await page.close();
  }
});
