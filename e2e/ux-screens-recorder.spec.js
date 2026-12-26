// @ts-check
/**
 * Screenshots of the control window (UX 7): the countdown and the controls with the corner and
 * size in words, light and dark, written to design/screens/ux/. Runs only with SHUTTLE_SCREENS=1.
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startFakeServer } from './fake-server.mjs';
import { expect, test } from './fixtures.js';
import { ask, openSender, waitForRec } from './recorder-driver.js';

const OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'design', 'screens', 'ux');

test.skip(!process.env['SHUTTLE_SCREENS'], 'set SHUTTLE_SCREENS=1 to write the screenshots');
test.use({
  extraBrowserArgs: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream=fps=30', '--auto-select-desktop-capture-source=Blank fixture'],
});

/** @type {import('./fake-server.mjs').FakeServer} */
let server;
test.beforeEach(async () => {
  server = await startFakeServer();
});
test.afterEach(async () => {
  await server.stop();
});

for (const scheme of /** @type {const} */ (['light', 'dark'])) {
  test(`control window (${scheme})`, async ({ context, extensionId }) => {
    test.setTimeout(90_000);
    const fixture = await context.newPage();
    await fixture.goto(`${server.origin}/fixture/blank.html`);
    const popup = await openSender(context, extensionId, 'popup');
    await popup.evaluate(async () => {
      const { saveSettings } = await import(chrome.runtime.getURL('src/shared/settings.js'));
      await saveSettings({ source: 'screen', cameraOn: true, micOn: false, countdown: true, screenBubble: { corner: 'bottom-left', size: 'M' } });
    });
    const opened = context.waitForEvent('page', { predicate: (p) => p.url().includes('src/recorder/recorder.html') });
    const options = { kind: 'video', source: 'screen', camera: true, cameraDeviceId: null, mic: false, micDeviceId: null, tabAudio: false, captureSteps: false, quality: 'standard', countdown: true, keepHere: false };
    await ask(popup, 'sw', 'sw/open-recorder', { options });
    const win = await opened;
    await win.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    // The real window is 400 wide.
    await win.setViewportSize({ width: 400, height: 244 });
    await waitForRec(popup, (r) => r?.state === 'countdown', 'countdown');
    await expect(win.getByRole('checkbox', { name: 'Skip the countdown next time' })).toBeVisible();
    await win.screenshot({ path: path.join(OUT, `recorder-countdown-${scheme}.png`) });
    await win.keyboard.press('Enter');
    const rec = /** @type {Record<string, any>} */ (await waitForRec(popup, (r) => r?.state === 'recording', 'recording', 5000));
    await expect(win.getByRole('toolbar', { name: 'Recording controls' })).toBeVisible();
    await win.waitForTimeout(400);
    await win.screenshot({ path: path.join(OUT, `recorder-recording-${scheme}.png`) });
    await ask(popup, 'offscreen', 'off/command', { sessionId: rec['sessionId'], command: 'stop', reason: 'stopped' });
    await waitForRec(popup, (r) => r === null, 'idle');
  });
}
