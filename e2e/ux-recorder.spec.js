// @ts-check
/**
 * UX item 7, the control window (src/recorder): the camera corner and size are named in words,
 * not "TL" and "S", and the countdown over the camera preview starts on Enter.
 */

import { startFakeServer } from './fake-server.mjs';
import { expect, test } from './fixtures.js';
import { ask, openSender, waitForRec } from './recorder-driver.js';
import { delay } from './util.js';

test.use({
  extraBrowserArgs: [
    '--use-fake-ui-for-media-stream',
    '--use-fake-device-for-media-stream=fps=30',
    '--auto-select-desktop-capture-source=Blank fixture',
  ],
});

/** @type {import('./fake-server.mjs').FakeServer} */
let server;
test.beforeEach(async () => {
  server = await startFakeServer();
});
test.afterEach(async () => {
  await server.stop();
});

test('screen recording window: corner and size are words with the same accessible names (UX 7)', async ({ context, extensionId }) => {
  test.setTimeout(90_000);
  const fixture = await context.newPage();
  await fixture.goto(`${server.origin}/fixture/blank.html`);
  const popup = await openSender(context, extensionId, 'popup');
  await popup.evaluate(async () => {
    const { saveSettings } = await import(chrome.runtime.getURL('src/shared/settings.js'));
    await saveSettings({ source: 'screen', cameraOn: true, micOn: false, countdown: false, screenBubble: { corner: 'bottom-left', size: 'M' } });
  });
  const opened = context.waitForEvent('page', { predicate: (p) => p.url().includes('src/recorder/recorder.html') });
  const options = { kind: 'video', source: 'screen', camera: true, cameraDeviceId: null, mic: false, micDeviceId: null, tabAudio: false, captureSteps: false, quality: 'standard', countdown: false, keepHere: false };
  await ask(popup, 'sw', 'sw/open-recorder', { options });
  const win = await opened;
  const rec = /** @type {Record<string, any>} */ (await waitForRec(popup, (r) => r?.state === 'recording', 'recording', 15_000));
  await expect(win.getByRole('toolbar', { name: 'Recording controls' })).toBeVisible();

  const corner = win.getByRole('radiogroup', { name: 'Corner' });
  await expect(corner.getByRole('radio')).toHaveText(['Top left', 'Top right', 'Bottom left', 'Bottom right']);
  const size = win.getByRole('radiogroup', { name: 'Size' });
  await expect(size.getByRole('radio')).toHaveText(['Small', 'Medium', 'Large']);
  // The name a screen reader says is the visible word, and every choice is fully on screen.
  for (const name of ['Top left', 'Top right', 'Bottom left', 'Bottom right']) {
    await expect(corner.getByRole('radio', { name, exact: true })).toBeVisible();
  }
  // At the real window size (400 x 244) every choice still fits across, wrapping to a second line.
  await win.setViewportSize({ width: 400, height: 244 });
  const view = win.viewportSize();
  for (const radio of await win.getByRole('radio').all()) {
    const b = await radio.boundingBox();
    if (!b || !view) throw new Error('no box');
    expect(b.x).toBeGreaterThanOrEqual(0);
    expect(b.x + b.width).toBeLessThanOrEqual(view.width);
    expect(b.y + b.height).toBeLessThanOrEqual(view.height);
  }
  await ask(popup, 'offscreen', 'off/command', { sessionId: rec['sessionId'], command: 'stop', reason: 'stopped' });
  await waitForRec(popup, (r) => r === null, 'idle');
});

test('camera only window: Enter on the countdown starts the recording at once (UX 7)', async ({ context, extensionId }) => {
  test.setTimeout(60_000);
  const popup = await openSender(context, extensionId, 'popup');
  await popup.evaluate(async () => {
    const { saveSettings } = await import(chrome.runtime.getURL('src/shared/settings.js'));
    await saveSettings({ source: 'camera', cameraOn: true, micOn: false, countdown: true });
  });
  const opened = context.waitForEvent('page', { predicate: (p) => p.url().includes('src/recorder/recorder.html?source=camera') });
  const options = { kind: 'video', source: 'camera', camera: true, cameraDeviceId: null, mic: false, micDeviceId: null, tabAudio: false, captureSteps: false, quality: 'standard', countdown: true, keepHere: false };
  await ask(popup, 'sw', 'sw/open-recorder', { options });
  const win = await opened;
  const counting = /** @type {Record<string, any>} */ (await waitForRec(popup, (r) => r?.state === 'countdown', 'countdown'));
  await expect(win.locator('.b3-count-text')).toHaveText('Recording starts in 3');
  await expect(win.getByRole('button', { name: /Start now/ })).toBeFocused();
  const pressed = Date.now();
  await win.keyboard.press('Enter');
  await waitForRec(popup, (r) => r?.state === 'recording', 'recording right after Enter', 2500);
  expect(Date.now() - pressed).toBeLessThan(2500);
  await delay(500);
  await ask(popup, 'offscreen', 'off/command', { sessionId: counting['sessionId'], command: 'stop', reason: 'stopped' });
  await waitForRec(popup, (r) => r === null, 'idle');
});
