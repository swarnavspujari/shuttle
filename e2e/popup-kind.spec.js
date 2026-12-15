// @ts-check
/**
 * The popup's kind choice (Video or Steps only): first run is Video, the last kind used is
 * preselected next time, both start with one click, Narrate shows in steps mode, and the one-time
 * "Steps + narration" hint goes away for good (and waits while a notice needs the room).
 */

import { SERVER_SEED, expect, openPage, sentMessages, test } from './popup-support.js';

const POPUP = 'src/popup/popup.html';
const HINT = 'Steps + narration use about a tenth of the storage of a video';

/** @param {import('@playwright/test').Page} page */
const stored = (page) => page.evaluate(async () => /** @type {any} */ ((await chrome.storage.local.get('settings'))).settings);

test('first run is Video; picking Steps only is remembered and shows Narrate', async ({ context, extensionId }) => {
  const page = await openPage(context, extensionId, POPUP, { seed: SERVER_SEED });
  const group = page.getByRole('radiogroup', { name: 'What to capture' });
  await expect(group.getByRole('radio', { name: 'Video' })).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByRole('button', { name: 'Record this tab' })).toBeVisible();
  await expect(page.getByRole('switch', { name: 'Narrate' })).toHaveCount(0);

  await group.getByRole('radio', { name: 'Steps only' }).click();
  await expect(group.getByRole('radio', { name: 'Steps only' })).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByRole('switch', { name: 'Narrate' })).toBeVisible();
  await expect(page.getByText('Narrate (audio is used for the transcript only)')).toBeVisible();
  // No video choices in steps mode.
  await expect(page.getByRole('radiogroup', { name: 'What to record' })).toHaveCount(0);
  await expect(page.getByRole('switch', { name: 'Camera' })).toHaveCount(0);
  await expect.poll(async () => (await stored(page))?.lastKind).toBe('steps');

  // The next popup opens on it, and the primary button starts steps in one click.
  const again = await openPage(context, extensionId, POPUP);
  await expect(again.getByRole('radiogroup', { name: 'What to capture' }).getByRole('radio', { name: 'Steps only' })).toHaveAttribute('aria-checked', 'true');
  await expect(again.getByRole('button', { name: /^Capture steps/ })).toBeFocused();
  // One click goes on to the steps path (first run: the one-time all-pages question comes first).
  await again.getByRole('button', { name: /^Capture steps/ }).click();
  await expect(again.getByRole('heading', { name: 'Keep your camera and controls with you' })).toBeVisible();
});

test('Steps only starts with narration when the mic is on and a server is set up; Record video instead starts a video', async ({ context, extensionId }) => {
  const page = await openPage(context, extensionId, POPUP, {
    seed: { ...SERVER_SEED, settings: { version: 1, allSitesAsked: true, lastKind: 'steps', micOn: true } },
  });
  await page.getByRole('button', { name: 'Capture steps and narrate' }).click();
  await expect.poll(() => sentMessages(page).then((m) => m.length)).toBeGreaterThan(0);
  const [message] = await sentMessages(page);
  expect(message.options).toMatchObject({ kind: 'steps', source: null, camera: false, mic: true, tabAudio: false, captureSteps: true, countdown: false });

  const other = await openPage(context, extensionId, POPUP, { seed: { ...SERVER_SEED, settings: { version: 1, allSitesAsked: true, lastKind: 'steps' } } });
  await other.getByRole('button', { name: 'Record video instead' }).click();
  await expect.poll(() => sentMessages(other).then((m) => m.length)).toBeGreaterThan(0);
  expect((await sentMessages(other))[0].options).toMatchObject({ kind: 'video', source: 'tab' });
  await expect.poll(async () => (await stored(other))?.lastKind).toBe('video');
});

test('Narrate off, or no server: no microphone in a steps capture', async ({ context, extensionId }) => {
  const off = await openPage(context, extensionId, POPUP, {
    seed: { ...SERVER_SEED, settings: { version: 1, allSitesAsked: true, lastKind: 'steps', micOn: false } },
  });
  await expect(off.getByRole('switch', { name: 'Narrate' })).not.toBeChecked();
  await off.getByRole('button', { name: 'Capture steps', exact: true }).click();
  await expect.poll(() => sentMessages(off).then((m) => m.length)).toBeGreaterThan(0);
  expect((await sentMessages(off))[0].options.mic).toBe(false);

  await context.serviceWorkers()[0]?.evaluate(() => chrome.storage.local.remove('server'));
  const none = await openPage(context, extensionId, POPUP, { seed: { settings: { version: 1, allSitesAsked: true, lastKind: 'steps', micOn: true } } });
  await expect(none.getByText(/Narrate needs your server/)).toBeVisible();
  await expect(none.getByRole('switch', { name: 'Narrate' })).toBeDisabled();
  await none.getByRole('button', { name: 'Capture steps', exact: true }).click();
  await expect.poll(() => sentMessages(none).then((m) => m.length)).toBeGreaterThan(0);
  expect((await sentMessages(none))[0].options.mic).toBe(false);
});

test('the Steps + narration hint shows once, under the bar, and closing it ends it for good', async ({ context, extensionId }) => {
  const page = await openPage(context, extensionId, POPUP, { seed: SERVER_SEED });
  await expect(page.getByText(HINT)).toBeVisible();
  await page.getByRole('button', { name: 'Dismiss hint' }).click();
  await expect(page.getByText(HINT)).toHaveCount(0);
  await expect.poll(async () => (await stored(page))?.stepsHintSeen).toBe(true);
  const again = await openPage(context, extensionId, POPUP);
  await expect(again.getByRole('radiogroup', { name: 'What to capture' })).toBeVisible();
  await expect(again.getByText(HINT)).toHaveCount(0);
});

test('the hint also ends with the first steps capture', async ({ context, extensionId }) => {
  const page = await openPage(context, extensionId, POPUP, { seed: { ...SERVER_SEED, settings: { version: 1, allSitesAsked: true } } });
  await expect(page.getByText(HINT)).toBeVisible();
  await page.getByRole('button', { name: 'Capture steps only' }).click();
  await expect.poll(() => sentMessages(page).then((m) => m.length)).toBeGreaterThan(0);
  await expect.poll(async () => (await stored(page))?.stepsHintSeen).toBe(true);
});
