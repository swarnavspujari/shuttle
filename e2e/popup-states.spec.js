// @ts-check
/**
 * Popup states 1.1 to 1.8 (docs/product/screens.md) and the stories S-01 AC3-AC4, S-02 AC9 and
 * AC12. The popup runs as a tab at its real width; the service worker's replies are stubbed.
 */

import { SERVER_SEED, expect, openPage, seedVideoRecords, sentMessages, test } from './popup-support.js';

const POPUP = 'src/popup/popup.html';

test.describe('ready (1.1)', () => {
  test('Record has focus, a spoken name, and the shortcut', async ({ context, extensionId }) => {
    const page = await openPage(context, extensionId, POPUP, { seed: SERVER_SEED });
    const record = page.getByRole('button', { name: 'Record this tab' });
    await expect(record).toBeFocused();
    await expect(record).toContainText('Record');
    await expect(record.locator('.n-kbd')).toHaveText(['Alt', 'Shift', 'R']);
    await expect(page.getByRole('button', { name: 'Capture steps only' })).toBeVisible();
  });

  test('footer: connected shows the host', async ({ context, extensionId }) => {
    const page = await openPage(context, extensionId, POPUP, { seed: SERVER_SEED });
    await expect(page.locator('.pop-foot')).toContainText('Links go to shuttle.acme.workers.dev');
  });

  test('S-01 AC4: no server: footer says so and "Set up your server" opens the setup page', async ({ context, extensionId }) => {
    const page = await openPage(context, extensionId, POPUP);
    await expect(page.locator('.pop-foot')).toContainText('Saving to this computer only.');
    await page.getByRole('button', { name: 'Set up your server' }).click();
    const created = await page.evaluate(() => /** @type {any} */ (window).__b4.created);
    expect(created).toEqual([`chrome-extension://${extensionId}/src/setup/setup.html`]);
  });

  test('the source is remembered and Record is named after it', async ({ context, extensionId }) => {
    const page = await openPage(context, extensionId, POPUP, { seed: SERVER_SEED });
    await page.getByRole('radio', { name: 'Screen or window' }).click();
    await expect(page.getByRole('button', { name: 'Record screen or window' })).toBeVisible();
    await expect(page.getByText("You'll pick a screen or window next.")).toBeVisible();
    await expect(page.getByText('Your camera is added to the video. You can pick its corner next.')).toBeVisible();
    await expect(page.getByText('Also make a Pattern: step-by-step guide of every click. Steps are captured in Chrome tabs only.')).toBeVisible();
    // Saves are asynchronous (the hide words go to IndexedDB first): wait for the record.
    await expect.poll(() => page.evaluate(async () => /** @type {any} */ ((await chrome.storage.local.get('settings'))).settings?.source)).toBe('screen');
    await page.reload();
    await expect(page.getByRole('radio', { name: 'Screen or window' })).toHaveAttribute('aria-checked', 'true');
  });

  test('camera only: camera forced on, steps hidden (1.3)', async ({ context, extensionId }) => {
    const page = await openPage(context, extensionId, POPUP, { seed: { ...SERVER_SEED, settings: { version: 1, source: 'camera' } } });
    await expect(page.getByRole('button', { name: 'Record camera only' })).toBeVisible();
    await expect(page.getByRole('switch', { name: 'Camera' })).toBeDisabled();
    await expect(page.getByRole('switch', { name: 'Camera' })).toBeChecked();
    await expect(page.getByText('Camera only needs the camera.')).toBeVisible();
    await expect(page.getByRole('switch', { name: 'Capture steps' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Capture steps only' })).toHaveCount(0);
    await expect(page.getByLabel('Camera preview')).toBeVisible();
  });

  test('the camera and microphone switches save at once; off shows "Camera off"', async ({ context, extensionId }) => {
    const page = await openPage(context, extensionId, POPUP, { seed: SERVER_SEED });
    await page.getByRole('switch', { name: 'Camera' }).click();
    await expect(page.getByText('Camera off')).toBeVisible();
    await page.getByRole('switch', { name: 'Microphone' }).click();
    await expect(page.getByText('Microphone off')).toBeVisible();
    await expect.poll(() => page.evaluate(async () => /** @type {any} */ ((await chrome.storage.local.get('settings'))).settings)).toMatchObject({ cameraOn: false, micOn: false });
  });

  test('the mic meter moves with the fake microphone (S-01 AC2 for the popup)', async ({ context, extensionId }) => {
    const page = await openPage(context, extensionId, POPUP, { seed: SERVER_SEED });
    const meter = page.getByRole('meter', { name: 'Microphone level' });
    await expect(meter).toBeVisible();
    const seen = new Set();
    for (let i = 0; i < 40 && seen.size < 2; i++) {
      seen.add(await meter.getAttribute('aria-valuenow'));
      await page.waitForTimeout(100);
    }
    expect(seen.size).toBeGreaterThan(1);
  });

  test('Capture steps shows its hint and saves', async ({ context, extensionId }) => {
    const page = await openPage(context, extensionId, POPUP, { seed: SERVER_SEED });
    await expect(page.getByText('Also make a Pattern: step-by-step guide of every click.')).toBeVisible();
    await page.getByRole('switch', { name: 'Capture steps' }).click();
    // It saves a moment after the click, so wait for it.
    await expect
      .poll(() => page.evaluate(async () => /** @type {any} */ ((await chrome.storage.local.get('settings'))).settings?.captureSteps))
      .toBe(true);
  });
});

test.describe('starting', () => {
  test('Record sends sw/rec-start with the saved setup and closes the popup', async ({ context, extensionId }) => {
    const page = await openPage(context, extensionId, POPUP, {
      seed: { ...SERVER_SEED, settings: { version: 1, allSitesAsked: true, micOn: true, cameraOn: false } },
    });
    await page.getByRole('button', { name: 'Record this tab' }).click();
    await expect.poll(() => sentMessages(page).then((m) => m.length)).toBeGreaterThan(0);
    const [message] = await sentMessages(page);
    expect(message).toMatchObject({ v: 1, target: 'sw', type: 'sw/rec-start', tabId: 7, streamId: null });
    expect(message.options).toMatchObject({ kind: 'video', source: 'tab', camera: false, mic: true, countdown: true });
    expect(await page.evaluate(() => /** @type {any} */ (window).__b4.closed)).toBe(true);
  });

  test('Screen or window opens the control window instead', async ({ context, extensionId }) => {
    const page = await openPage(context, extensionId, POPUP, { seed: { ...SERVER_SEED, settings: { version: 1, source: 'screen' } } });
    await page.getByRole('button', { name: 'Record screen or window' }).click();
    await expect.poll(() => sentMessages(page).then((m) => m.length)).toBeGreaterThan(0);
    const [message] = await sentMessages(page);
    expect(message.type).toBe('sw/open-recorder');
    expect(message.options.source).toBe('screen');
  });

  test('"Capture steps only" starts a steps-only session', async ({ context, extensionId }) => {
    const page = await openPage(context, extensionId, POPUP, { seed: { ...SERVER_SEED, settings: { version: 1, allSitesAsked: true } } });
    await page.getByRole('button', { name: 'Capture steps only' }).click();
    await expect.poll(() => sentMessages(page).then((m) => m.length)).toBeGreaterThan(0);
    const [message] = await sentMessages(page);
    // The quick button never narrates (Narrate is a switch of the Steps only view).
    expect(message.options).toMatchObject({ kind: 'steps', source: null, camera: false, mic: false, captureSteps: true, countdown: false });
  });
});

test.describe('permissions and restricted pages (1.4, 1.5)', () => {
  test('1.4: first run asks, and Allow opens the welcome page', async ({ context, extensionId }) => {
    const page = await openPage(context, extensionId, POPUP, { stub: { mic: 'prompt', camera: 'prompt' } });
    await expect(page.getByText('Let Shuttle use your microphone and camera. Chrome will ask once.')).toBeVisible();
    const record = page.getByRole('button', { name: 'Record without sound' });
    await expect(record).toBeVisible();
    await expect(record).not.toHaveClass(/n-btn-rec/);
    await expect(page.getByRole('switch', { name: 'Microphone' })).toBeDisabled();
    await page.getByRole('button', { name: 'Allow', exact: true }).click();
    const created = await page.evaluate(() => /** @type {any} */ (window).__b4.created);
    expect(created).toEqual([`chrome-extension://${extensionId}/src/welcome/welcome.html#devices`]);
  });

  test('S-01 AC3: blocked microphone: notice, "How to fix", "Record without sound"', async ({ context, extensionId }) => {
    const page = await openPage(context, extensionId, POPUP, { stub: { mic: 'denied', camera: 'denied' } });
    await expect(page.getByText('The microphone is blocked for Shuttle.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Record without sound' })).toBeVisible();
    await page.getByRole('button', { name: 'How to fix' }).click();
    const created = await page.evaluate(() => /** @type {any} */ (window).__b4.created);
    expect(created).toEqual([`chrome-extension://${extensionId}/src/welcome/welcome.html#blocked`]);
  });

  test('Record without sound starts with the microphone off', async ({ context, extensionId }) => {
    const page = await openPage(context, extensionId, POPUP, {
      stub: { mic: 'prompt', camera: 'prompt' },
      seed: { settings: { version: 1, allSitesAsked: true } },
    });
    await page.getByRole('button', { name: 'Record without sound' }).click();
    await expect.poll(() => sentMessages(page).then((m) => m.length)).toBeGreaterThan(0);
    const [message] = await sentMessages(page);
    expect(message.options).toMatchObject({ mic: false, camera: false });
  });

  test('S-02 AC9: on a chrome:// page "This tab" is disabled and Screen or window is selected', async ({ context, extensionId }) => {
    const page = await openPage(context, extensionId, POPUP, { stub: { tab: { url: 'chrome://settings/' } } });
    await expect(page.getByRole('radio', { name: 'This tab' })).toHaveAttribute('aria-disabled', 'true');
    await expect(page.getByRole('radio', { name: 'Screen or window' })).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByText("Chrome doesn't let extensions record this page. Pick Screen or window, or go to another tab.")).toBeVisible();
    await expect(page.getByRole('switch', { name: 'Capture steps' })).toBeVisible();
    // The saved choice is not overwritten by what the page forced.
    await page.getByRole('radio', { name: 'This tab' }).click({ force: true });
    await expect(page.getByRole('radio', { name: 'Screen or window' })).toHaveAttribute('aria-checked', 'true');
  });
});

test.describe('notices (1.7)', () => {
  test('owner key rejected: error notice with "Fix it" to the setup page', async ({ context, extensionId }) => {
    const page = await openPage(context, extensionId, POPUP, {
      seed: { ...SERVER_SEED, serverStatus: { ok: false, code: 'E_SERVER_AUTH', usage: null, checkedAt: 1 } },
    });
    await expect(page.getByText("Your server didn't accept the owner key.")).toBeVisible();
    await page.getByRole('button', { name: 'Fix it' }).click();
    const created = await page.evaluate(() => /** @type {any} */ (window).__b4.created);
    expect(created).toEqual([`chrome-extension://${extensionId}/src/setup/setup.html`]);
  });

  test('server unreachable: info notice, and you can still record', async ({ context, extensionId }) => {
    const page = await openPage(context, extensionId, POPUP, {
      seed: { ...SERVER_SEED, serverStatus: { ok: false, code: 'E_SERVER_UNREACHABLE', usage: null, checkedAt: 1 } },
    });
    await expect(page.getByText("Can't reach your server. You can still record; we'll send it later.")).toBeVisible();
    await expect(page.getByRole('button', { name: 'Record this tab' })).toBeEnabled();
  });

  test('at most two notices, the most severe first', async ({ context, extensionId }) => {
    const page = await openPage(context, extensionId, POPUP, {
      seed: {
        ...SERVER_SEED,
        serverStatus: { ok: true, code: 'E_SERVER_FULL', usage: { bytes: 9e9, videos: 3, capBytes: 9e9, maxVideoBytes: 4e9 }, checkedAt: 1 },
      },
    });
    await expect(page.locator('[data-notice]')).toHaveCount(1);
    await expect(page.locator('[data-notice="server-full"]')).toContainText('Your server is full (9.0 GB of 9.0 GB).');
  });

  test('Record stays in view with notices above (it does not scroll away)', async ({ context, extensionId }) => {
    const page = await openPage(context, extensionId, POPUP, { stub: { mic: 'prompt', camera: 'prompt' } });
    const box = await page.getByRole('button', { name: 'Record without sound' }).boundingBox();
    expect(box).not.toBeNull();
    expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(600);
  });
});

test.describe('one-time all-pages ask (1.8, S-02 AC12)', () => {
  test('first Record with the camera on shows the panel and does not start; "Record without it" starts', async ({ context, extensionId }) => {
    const page = await openPage(context, extensionId, POPUP, { seed: SERVER_SEED });
    await page.getByRole('button', { name: 'Record this tab' }).click();
    await expect(page.getByRole('heading', { name: 'Keep your camera and controls with you' })).toBeVisible();
    await expect(
      page.getByText(
        'When you move to another site while recording, Shuttle can keep your camera, controls and step capture with you. Chrome will ask to let Shuttle read and change sites. Shuttle only uses this while you record.',
      ),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Allow and record' })).toBeFocused();
    expect(await sentMessages(page)).toEqual([]);
    await page.getByRole('button', { name: 'Record without it' }).click();
    await expect.poll(() => sentMessages(page).then((m) => m.length)).toBeGreaterThan(0);
    expect((await sentMessages(page))[0].type).toBe('sw/rec-start');
    await expect.poll(() => page.evaluate(async () => /** @type {any} */ ((await chrome.storage.local.get('settings'))).settings?.allSitesAsked)).toBe(true);
    // Next time: no panel.
    const again = await openPage(context, extensionId, POPUP);
    await again.getByRole('button', { name: 'Record this tab' }).click();
    await expect.poll(() => sentMessages(again).then((m) => m.length)).toBeGreaterThan(0);
    await expect(again.getByRole('heading', { name: 'Keep your camera and controls with you' })).toHaveCount(0);
  });

  test('"Allow and record" asks Chrome for <all_urls> from the click, then starts', async ({ context, extensionId }) => {
    const page = await openPage(context, extensionId, POPUP, { seed: SERVER_SEED });
    await page.getByRole('button', { name: 'Record this tab' }).click();
    await page.getByRole('button', { name: 'Allow and record' }).click();
    await expect.poll(() => sentMessages(page).then((m) => m.length)).toBeGreaterThan(0);
    const requests = await page.evaluate(() => /** @type {any} */ (window).__b4.requests);
    expect(requests).toEqual([{ origins: ['<all_urls>'] }]);
    expect((await sentMessages(page))[0].type).toBe('sw/rec-start');
  });

  test('no panel when there is no camera and no steps (nothing to keep)', async ({ context, extensionId }) => {
    const page = await openPage(context, extensionId, POPUP, { seed: { ...SERVER_SEED, settings: { version: 1, cameraOn: false } } });
    await page.getByRole('button', { name: 'Record this tab' }).click();
    await expect.poll(() => sentMessages(page).then((m) => m.length)).toBeGreaterThan(0);
    await expect(page.getByRole('heading', { name: 'Keep your camera and controls with you' })).toHaveCount(0);
  });

  test('after "Record without it" the popup offers "Keep them on every page"', async ({ context, extensionId }) => {
    const page = await openPage(context, extensionId, POPUP, { seed: { ...SERVER_SEED, settings: { version: 1, allSitesAsked: true } } });
    await expect(page.getByText('Your camera and controls stay on this site only.')).toBeVisible();
    await page.getByRole('button', { name: 'Keep them on every page' }).click();
    const requests = await page.evaluate(() => /** @type {any} */ (window).__b4.requests);
    expect(requests).toEqual([{ origins: ['<all_urls>'] }]);
    await expect(page.getByText('Your camera and controls stay on this site only.')).toHaveCount(0);
  });

  test('when access is already granted the line and the panel never show', async ({ context, extensionId }) => {
    const page = await openPage(context, extensionId, POPUP, { stub: { allSites: true }, seed: { ...SERVER_SEED, settings: { version: 1, allSitesAsked: true } } });
    await expect(page.getByText('Your camera and controls stay on this site only.')).toHaveCount(0);
  });
});

test.describe('recording in progress (1.6)', () => {
  /** A recording that is 2:14 old at the moment of the call (the timer counts on from `clockAt`). */
  const makeRec = () => {
    const now = Date.now();
    return {
      sessionId: '11111111-1111-4111-8111-111111111111',
      videoId: 'v_AAAAAAAAAAAAAAAAAAAAAA',
      kind: 'video', source: 'tab', state: 'recording', tabId: 7, windowId: 1,
      startedAt: now - 134_000, activeMs: 134_000, clockAt: now, limitMs: 7_200_000,
      micOn: true, micMuted: false, cameraOn: true, cameraHidden: false, captureSteps: true, stepCount: 6,
      server: 'sending', link: null, stopReason: null, warning: null,
    };
  };
  let rec = makeRec();
  test.beforeEach(() => {
    rec = makeRec();
  });

  test('shows the heading, the timer, the page and the steps; Stop is focused', async ({ context, extensionId }) => {
    const page = await openPage(context, extensionId, POPUP, { stub: { rec } });
    await expect(page.getByRole('heading', { name: 'Recording' })).toBeVisible();
    const timer = page.getByRole('timer', { name: 'Recording time' });
    await expect(timer).toHaveAttribute('aria-live', 'off');
    await expect(timer).toHaveText(/^02:\d\d$/);
    await expect(page.getByText('This tab · Northwind Admin – Payments')).toBeVisible();
    await expect(page.getByText('6 steps')).toBeVisible();
    await expect(page.getByRole('button', { name: /^Stop/ })).toBeFocused();
    await expect(page.getByRole('button', { name: 'Pause' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Go to the recording tab' })).toBeVisible();
    await expect(page.getByText("Saving on this computer. We'll send it when your server is back.")).toBeHidden();
  });

  test('the timer keeps running', async ({ context, extensionId }) => {
    const page = await openPage(context, extensionId, POPUP, { stub: { rec } });
    const timer = page.getByRole('timer');
    const first = await timer.textContent();
    await expect.poll(async () => timer.textContent(), { timeout: 4000 }).not.toBe(first);
  });

  test('Pause and Stop send commands to the recorder', async ({ context, extensionId }) => {
    const page = await openPage(context, extensionId, POPUP, { stub: { rec } });
    await page.getByRole('button', { name: 'Pause' }).click();
    await page.getByRole('button', { name: /^Stop/ }).click();
    await expect.poll(() => sentMessages(page).then((m) => m.filter((x) => x.type === 'off/command').length)).toBe(2);
    const commands = (await sentMessages(page)).filter((m) => m.type === 'off/command');
    expect(commands[0]).toMatchObject({ target: 'offscreen', sessionId: rec.sessionId, command: 'pause', reason: null });
    expect(commands[1]).toMatchObject({ command: 'stop', reason: 'stopped' });
  });

  test('paused: heading "Paused", button "Resume"; offline line shows', async ({ context, extensionId }) => {
    const page = await openPage(context, extensionId, POPUP, { stub: { rec: { ...rec, state: 'paused', server: 'offline' } } });
    await expect(page.getByRole('heading', { name: 'Paused' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Resume' })).toBeVisible();
    await expect(page.getByText("Saving on this computer. We'll send it when your server is back.")).toBeVisible();
  });

  test('steps-only: "Capturing steps", no timer, "Pause" and "Finish"', async ({ context, extensionId }) => {
    const page = await openPage(context, extensionId, POPUP, { stub: { rec: { ...rec, kind: 'steps', source: null, stepCount: 4 } } });
    await expect(page.getByRole('heading', { name: 'Capturing steps' })).toBeVisible();
    await expect(page.getByRole('timer')).toHaveCount(0);
    await expect(page.getByText('4 steps')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Finish' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Pause' })).toBeVisible();
  });

  test('controls that were missing on this page come back with the notice', async ({ context, extensionId }) => {
    const page = await openPage(context, extensionId, POPUP, { stub: { rec, injected: true, allSites: false } });
    await expect(
      page.getByText("Your camera and controls weren't on this page, because Shuttle can only work on sites you allow. They're back now."),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Keep them on every page' }).click();
    const requests = await page.evaluate(() => /** @type {any} */ (window).__b4.requests);
    expect(requests).toEqual([{ origins: ['<all_urls>'] }]);
  });
});

test.describe('a recording that was cut short (1.7, 8.3)', () => {
  const seed = SERVER_SEED;
  const recovered = { id: 'v_BBBBBBBBBBBBBBBBBBBBBB', state: 'recovered', createdAt: new Date(2026, 11, 13, 14, 5).getTime(), durationMs: 177_000 };

  test('shows the notice with Open and Delete', async ({ context, extensionId }) => {
    await seedVideoRecords(context, extensionId, [recovered]);
    const page = await openPage(context, extensionId, POPUP, { seed });
    const notice = page.locator('[data-notice="recovered"]');
    await expect(notice).toContainText(/^A recording was cut short on .*13.* at .*\(2:57\)\. It's saved\./);
    await notice.getByRole('button', { name: 'Open' }).click();
    const created = await page.evaluate(() => /** @type {any} */ (window).__b4.created);
    expect(created).toEqual([`chrome-extension://${extensionId}/src/review/review.html?id=v_BBBBBBBBBBBBBBBBBBBBBB`]);
  });

  test('Delete asks first, "Keep it" keeps it, "Delete" removes it', async ({ context, extensionId }) => {
    await seedVideoRecords(context, extensionId, [recovered]);
    const page = await openPage(context, extensionId, POPUP, { seed });
    const notice = page.locator('[data-notice="recovered"]');
    await notice.getByRole('button', { name: 'Delete' }).click();
    const dialog = page.getByRole('dialog', { name: 'Delete the cut-short recording?' });
    await expect(dialog).toContainText("It's 2:57 long. This can't be undone.");
    await expect(dialog.getByRole('button', { name: 'Keep it' })).toBeFocused();
    await dialog.getByRole('button', { name: 'Keep it' }).click();
    await expect(notice).toBeVisible();
    await notice.getByRole('button', { name: 'Delete' }).click();
    await page.getByRole('button', { name: 'Delete', exact: true }).last().click();
    await expect(notice).toHaveCount(0);
    const messages = await sentMessages(page);
    expect(messages.some((m) => m.type === 'sw/delete-video' && m.videoId === 'v_BBBBBBBBBBBBBBBBBBBBBB')).toBe(true);
  });
});
