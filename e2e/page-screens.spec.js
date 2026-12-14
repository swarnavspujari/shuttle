// @ts-check
/**
 * Screenshots of the in-page UI and the control window, light and dark, for design review
 * (`design/screens/b3/`, see OUT). Each test also checks the state it shows.
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  expect,
  extFrame,
  frameBox,
  mountUi,
  realClick,
  recState,
  setRec,
  test,
} from './page-harness.js';
import { pollUntil } from './util.js';

// `SHUTTLE_SCREENS=1 npx playwright test e2e/page-screens.spec.js` refreshes the review images in
// design/screens/b3/; other runs write them below test-results/ and leave the repository alone.
const OUT = process.env['SHUTTLE_SCREENS']
  ? path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'design', 'screens', 'b3')
  : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'test-results', 'b3-screens');

/** @typedef {import('@playwright/test').Page} Page */
/** @typedef {import('@playwright/test').Frame} Frame */

/**
 * @param {Page} page
 * @param {Frame} frame
 * @param {string} name
 * @param {number} [margin]
 */
async function shootAround(page, frame, name, margin = 24) {
  const b = await pollUntil(() => frameBox(frame), { message: `${name} box` });
  await page.waitForTimeout(250);
  const x = Math.max(0, b.x - margin);
  const y = Math.max(0, b.y - margin);
  await page.screenshot({
    path: path.join(OUT, `${name}.png`),
    clip: {
      x,
      y,
      width: Math.min(1280 - x, b.width + 2 * margin),
      height: Math.min(720 - y, b.height + 2 * margin),
    },
  });
}

for (const scheme of /** @type {const} */ (['light', 'dark'])) {
  test(`countdown (${scheme})`, async ({ h, page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto(`${h.origin}/bucket.html`);
    await mountUi(h, page, { countdown: true, rec: { state: 'countdown', activeMs: 0 } });
    const countdown = await extFrame(page, 'countdown');
    await expect(countdown.locator('.b3-count-text')).toHaveText('Recording starts in 3');
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(OUT, `countdown-${scheme}.png`) });
  });

  test(`pill recording, paused, collapsed, confirm, steps-only (${scheme})`, async ({ h, page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto(`${h.origin}/bucket.html`);
    await mountUi(h, page, { bubble: false, rec: { activeMs: 134_000 } });
    const pill = await extFrame(page, 'pill');
    await expect(pill.getByRole('button', { name: 'Pause (Alt+Shift+P)' })).toBeVisible();
    await shootAround(page, pill, `pill-recording-${scheme}`);

    await realClick(page, pill.getByRole('button', { name: 'Pause (Alt+Shift+P)' }));
    await expect(pill.getByRole('button', { name: 'Resume (Alt+Shift+P)' })).toBeVisible();
    await shootAround(page, pill, `pill-paused-hover-${scheme}`);
    await page.mouse.move(900, 200);
    await pill.getByRole('button', { name: 'Resume (Alt+Shift+P)' }).focus();
    await page.waitForTimeout(100);
    await shootAround(page, pill, `pill-paused-${scheme}`);

    await realClick(page, pill.getByRole('button', { name: 'Start over' }));
    await expect(pill.getByRole('button', { name: 'Keep recording' })).toBeFocused();
    await shootAround(page, pill, `pill-confirm-${scheme}`);
    await page.keyboard.press('Escape');

  });

  test(`pill collapsed, muted, camera hidden, offline (${scheme})`, async ({ h, page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto(`${h.origin}/bucket.html`);
    await mountUi(h, page, {
      bubble: false,
      rec: { server: 'offline', micMuted: true, cameraHidden: true, activeMs: 3_725_000 },
    });
    const pill = await extFrame(page, 'pill');
    await expect(pill.getByRole('button', { name: 'Unmute microphone' })).toBeVisible();
    await shootAround(page, pill, `pill-muted-offline-${scheme}`);
    await pollUntil(async () => ((await frameBox(pill))?.width ?? 999) < 200, {
      message: 'collapsed',
      timeoutMs: 6000,
    });
    await shootAround(page, pill, `pill-collapsed-${scheme}`);
  });

  test(`pill steps-only and offline (${scheme})`, async ({ h, page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto(`${h.origin}/bucket.html`);
    await mountUi(h, page, {
      kind: 'steps',
      bubble: false,
      rec: { kind: 'steps', source: null, micOn: false, cameraOn: false, stepCount: 4 },
    });
    const pill = await extFrame(page, 'pill');
    await expect(pill.getByText('Capturing steps · 4')).toBeVisible();
    await shootAround(page, pill, `pill-steps-${scheme}`);
  });

  test(`bubble S, M, L (${scheme})`, async ({ h, page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto(`${h.origin}/bucket.html`);
    await mountUi(h, page, { rec: { activeMs: 42_000 } });
    const bubble = await extFrame(page, 'bubble');
    const group = bubble.getByRole('group', { name: /^Camera bubble/ });
    await pollUntil(
      () => bubble.evaluate(() => (document.querySelector('video')?.readyState ?? 0) >= 2),
      { message: 'camera playing' },
    );
    await group.focus();
    await page.keyboard.press('-');
    await pollUntil(async () => (await frameBox(bubble))?.width === 140, { message: 'S' });
    await page.mouse.move(900, 200);
    await shootAround(page, bubble, `bubble-S-${scheme}`);
    await page.keyboard.press('+');
    await pollUntil(async () => (await frameBox(bubble))?.width === 200, { message: 'M' });
    await page.screenshot({ path: path.join(OUT, `page-with-bubble-and-pill-${scheme}.png`) });
    await page.keyboard.press('+');
    await pollUntil(async () => (await frameBox(bubble))?.width === 280, { message: 'L' });
    const b = await frameBox(bubble);
    if (b) await page.mouse.move(b.x + b.width / 2, b.y + b.height - 30);
    await shootAround(page, bubble, `bubble-L-hover-${scheme}`);
  });

  test(`control window: ready and nothing shared (${scheme})`, async ({ h, page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    const base = await h.sw.evaluate(() => chrome.runtime.getURL('src/recorder/recorder.html'));
    await page.setViewportSize({ width: 400, height: 420 });
    await page.goto(`${base}?source=screen&e2e-picker=never`);
    await pollUntil(
      () => page.evaluate(() => (document.querySelector('video')?.readyState ?? 0) >= 2),
      { message: 'camera' },
    );
    await page.screenshot({ path: path.join(OUT, `window-ready-${scheme}.png`) });
    await page.goto(`${base}?source=screen&e2e-picker=cancel`);
    await expect(page.getByText('Nothing was shared.')).toBeVisible();
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(OUT, `window-nothing-shared-${scheme}.png`) });
  });

  test(`control window: camera only (${scheme})`, async ({ h, page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    const base = await h.sw.evaluate(() => chrome.runtime.getURL('src/recorder/recorder.html'));
    // The screen-recording window is shot in e2e/record-screen.spec.js (it records for real).
    const cam = await h.context.newPage();
    await cam.emulateMedia({ colorScheme: scheme });
    await cam.setViewportSize({ width: 720, height: 520 });
    await setRec(h.sw, recState({ source: 'camera', tabId: null, captureSteps: false, state: 'starting' }));
    await cam.goto(`${base}?source=camera`);
    await pollUntil(
      () => cam.evaluate(() => (document.querySelector('video')?.readyState ?? 0) >= 2),
      { message: 'camera' },
    );
    await setRec(h.sw, recState({ source: 'camera', tabId: null, captureSteps: false, state: 'recording' }));
    await expect(cam.getByRole('toolbar')).toBeVisible();
    await cam.waitForTimeout(300);
    await cam.screenshot({ path: path.join(OUT, `window-camera-${scheme}.png`) });
  });
}
