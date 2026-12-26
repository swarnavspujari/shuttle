// @ts-check
/**
 * The in-page countdown, control pill and camera bubble (docs/product/screens.md 2, 4, 5; user
 * stories S-02 AC2, AC4-AC6, S-13 AC1-AC2, S-18; threat model T-18). Driven through the fake in
 * e2e/page-harness.js.
 */

import {
  SESSION_ID,
  expect,
  extFrame,
  frameBox,
  inject,
  lastShotPixels,
  messages,
  messagesOfType,
  mountUi,
  realClick,
  recState,
  sendPage,
  setRec,
  tabIdOf,
  test,
} from './page-harness.js';
import { pollUntil } from './util.js';

/** @typedef {import('@playwright/test').Page} Page */
/** @typedef {import('@playwright/test').Frame} Frame */

/**
 * @param {Frame} frame
 * @returns {Promise<{ x: number, y: number, width: number, height: number }>}
 */
async function box(frame) {
  const b = await frameBox(frame);
  if (!b) throw new Error('frame has no box');
  return b;
}

/**
 * Waits until the frame has drawn twice (its layout and position are current).
 * @param {Frame} frame
 */
async function drawn(frame) {
  await frame.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(undefined)))),
  );
}

/**
 * Waits until the frame's box satisfies `ok`.
 * @param {Frame} frame
 * @param {(b: { x: number, y: number, width: number, height: number }) => boolean} ok
 * @param {string} message
 */
async function boxWhere(frame, ok, message) {
  return pollUntil(
    async () => {
      const b = await frameBox(frame);
      return b && ok(b) ? b : null;
    },
    { message },
  );
}

test('countdown: 3-2-1 with Cancel, Esc cancels (screens.md 2, S-02 AC3)', async ({ h, page }) => {
  await page.goto(`${h.origin}/bucket.html`);
  await mountUi(h, page, { countdown: true, rec: { state: 'countdown', activeMs: 0 } });
  const countdown = await extFrame(page, 'countdown');
  await expect(countdown.locator('.b3-count-text')).toHaveText('Recording starts in 3');
  // "Start now" has focus (Enter starts at once); Cancel is next to it, and Esc cancels.
  await expect(countdown.getByRole('button', { name: /Start now/ })).toBeFocused();
  await expect(countdown.getByRole('button', { name: /Cancel/ })).toBeVisible();
  const b = await box(countdown);
  expect(b).toMatchObject({ x: 0, y: 0, width: 1280, height: 720 });
  // Esc acts on keydown. The key goes up only after the frame is gone: a key event still on its
  // way to a frame that is being removed is never acknowledged, and Playwright would wait forever.
  await page.keyboard.down('Escape');
  await pollUntil(async () => (await messagesOfType(h.sw, 'off/countdown-cancel')).length === 1, {
    message: 'countdown-cancel',
  });
  const [cancel] = await messagesOfType(h.sw, 'off/countdown-cancel');
  expect(cancel).toMatchObject({ sessionId: SESSION_ID });
  await pollUntil(async () => !page.frames().some((f) => f.url().includes('countdown.html')), {
    message: 'countdown removed',
  });
  await page.keyboard.up('Escape');
});

test('countdown: after 1 the overlay leaves, then countdown-done is sent (S-02 AC1, AC2)', async ({
  h,
  page,
}) => {
  await page.goto(`${h.origin}/bucket.html`);
  await mountUi(h, page, { countdown: true, rec: { state: 'countdown', activeMs: 0 } });
  const countdown = await extFrame(page, 'countdown');
  await expect(countdown.locator('.b3-count-text')).toHaveText('Recording starts in 2', { timeout: 2500 });
  await expect(countdown.locator('.b3-count-text')).toHaveText('Recording starts in 1', { timeout: 2500 });
  const sent = await pollUntil(async () => (await messagesOfType(h.sw, 'off/countdown-done'))[0], {
    message: 'countdown-done',
    timeoutMs: 3000,
  });
  expect(sent).toMatchObject({ sessionId: SESSION_ID });
  // When countdown-done arrives nothing of the overlay is drawn: a capture of the tab at that
  // moment has no scrim pixel in the centre (the fixture page is white there).
  const shot = await pollUntil(
    async () => {
      const s = await lastShotPixels(h.sw, [{ x: 560, y: 280, width: 160, height: 160 }]);
      return s.regions[0];
    },
    { message: 'capture at countdown-done' },
  );
  const darkest = Math.min(...shot.filter((_, i) => i % 4 !== 3));
  expect(darkest, 'no scrim or numeral pixel').toBeGreaterThan(240);
  await pollUntil(async () => !page.frames().some((f) => f.url().includes('countdown.html')), {
    message: 'countdown frame removed',
  });
});

test('pill: pause and resume, confirms, mute, steps counter (screens.md 4.1-4.4)', async ({
  h,
  page,
}) => {
  await page.goto(`${h.origin}/bucket.html`);
  await mountUi(h, page, { bubble: false });
  const pill = await extFrame(page, 'pill');
  await expect(pill.getByRole('timer', { name: 'Recording time' })).toHaveText(/^02:1\d$/);
  await expect(pill.getByText('6 steps')).toBeVisible();

  await realClick(page, pill.getByRole('button', { name: 'Pause (Alt+Shift+P)' }));
  await expect(pill.getByRole('button', { name: 'Resume (Alt+Shift+P)' })).toBeVisible();
  await expect(pill.getByRole('timer')).toContainText('Paused');
  await expect(pill.locator('[aria-live="polite"]')).toHaveText('Paused');

  await realClick(page, pill.getByRole('button', { name: 'Resume (Alt+Shift+P)' }));
  await expect(pill.locator('[aria-live="polite"]')).toHaveText('Recording again');

  await realClick(page, pill.getByRole('button', { name: 'Mute microphone' }));
  await expect(pill.getByRole('button', { name: 'Unmute microphone' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );

  // Start over: inline confirm, Keep recording has focus, Esc keeps recording.
  await realClick(page, pill.getByRole('button', { name: 'Start over' }));
  await expect(pill.getByText("Start over? This deletes what you've recorded.")).toBeVisible();
  await expect(pill.getByRole('button', { name: 'Keep recording' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(pill.getByRole('button', { name: 'Start over' })).toBeFocused();

  // Delete: confirm sends discard.
  await realClick(page, pill.getByRole('button', { name: 'Delete recording' }));
  await expect(pill.getByText('Delete this recording?')).toBeVisible();
  await realClick(page, pill.getByRole('button', { name: 'Delete', exact: true }));
  const commands = (await messagesOfType(h.sw, 'off/command')).map((m) => m.command);
  expect(commands).toEqual(['pause', 'resume', 'mute', 'discard']);

  // Steps counter and announcement follow rec.
  await setRec(h.sw, recState({ stepCount: 7 }));
  await expect(pill.getByText('7 steps')).toBeVisible();
  await expect(pill.locator('[aria-live="polite"]')).toHaveText(/^Step 7/);
});

test('pill: every icon button has a name equal to its tooltip (S-18 AC3)', async ({ h, page }) => {
  await page.goto(`${h.origin}/bucket.html`);
  await mountUi(h, page, { bubble: false, rec: { server: 'offline' } });
  const pill = await extFrame(page, 'pill');
  await expect(pill.getByRole('button', { name: 'Stop recording (Alt+Shift+R)' })).toBeVisible();
  const names = await pill
    .locator('.n-iconbtn, .b3-offline')
    .evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')));
  expect(names).toEqual([
    'Move controls',
    'Pause (Alt+Shift+P)',
    'Start over',
    'Delete recording',
    'Mute microphone',
    'Hide camera',
    "Saving on this computer. We'll send it when your server is back.",
    'Stop recording (Alt+Shift+R)',
  ]);
  for (const name of ['Start over', 'Hide camera']) {
    await pill.getByRole('button', { name }).focus();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    await expect(pill.locator('.b3-tip')).toHaveText(name);
  }
});

test('pill: collapses after 3 s, expands on focus, moves with the grip keys (S-02 AC6)', async ({
  h,
  page,
}) => {
  await page.goto(`${h.origin}/bucket.html`);
  await mountUi(h, page, { bubble: false });
  const pill = await extFrame(page, 'pill');
  await expect(pill.getByRole('button', { name: 'Pause (Alt+Shift+P)' })).toBeVisible();
  const wide = await box(pill);
  await expect(pill.getByRole('button', { name: 'Pause (Alt+Shift+P)' })).toBeHidden({
    timeout: 5000,
  });
  const small = await boxWhere(pill, (b) => b.width < 200, 'collapsed pill');
  expect(small.width).toBeLessThan(wide.width);
  // Tab from the page reaches the pill (the last focusable thing) and expands it.
  await pill.locator('.n-recbar').focus();
  await expect(pill.getByRole('button', { name: 'Pause (Alt+Shift+P)' })).toBeVisible();
  const before = await boxWhere(pill, (b) => b.width > 400, 'expanded pill');
  await pill.getByRole('button', { name: 'Move controls' }).focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Shift+ArrowUp');
  const after = await boxWhere(pill, (b) => b.x !== before.x, 'moved pill');
  expect(after.x - before.x).toBe(16);
  expect(before.y + before.height - (after.y + after.height)).toBe(64);
});

test('steps-only pill: capturing label, pause capturing, finish (S-13 AC1, AC2)', async ({
  h,
  page,
}) => {
  await page.goto(`${h.origin}/bucket.html`);
  await mountUi(h, page, {
    kind: 'steps',
    bubble: false,
    rec: { kind: 'steps', source: null, micOn: false, cameraOn: false, stepCount: 0 },
  });
  const pill = await extFrame(page, 'pill');
  await expect(pill.getByText('Capturing steps · 0')).toBeVisible();
  await expect(pill.getByRole('timer')).toHaveCount(0);
  await realClick(page, pill.getByRole('button', { name: 'Pause capturing' }));
  await expect(pill.getByRole('button', { name: 'Resume capturing' })).toBeVisible();
  await realClick(page, pill.getByRole('button', { name: 'Resume capturing' }));
  await realClick(page, pill.getByRole('button', { name: 'Finish' }));
  const commands = await messagesOfType(h.sw, 'off/command');
  expect(commands.map((m) => [m.command, m.reason])).toEqual([
    ['pause', null],
    ['resume', null],
    ['stop', 'stopped'],
  ]);
});

test('bubble: drag 300 px right, restored next time (S-02 AC4)', async ({ h, page }) => {
  await page.goto(`${h.origin}/bucket.html`);
  const tabId = await mountUi(h, page, { pill: false });
  const bubble = await extFrame(page, 'bubble');
  await expect(bubble.getByRole('group', { name: /^Camera bubble/ })).toBeVisible();
  const start = await boxWhere(bubble, (b) => b.width === 200, 'bubble M');
  expect(start).toMatchObject({ x: 16, width: 200, height: 200 });
  const cx = start.x + start.width / 2;
  const cy = start.y + 60;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  // One 30 px step at a time, each only after the frame has arrived where the last one put it
  // and both documents have drawn it there: a pointer event that comes while the frame is still
  // moving can carry screen coordinates from its old place, which made a fast drag land a step off.
  for (let i = 1; i <= 10; i += 1) {
    await page.mouse.move(cx + 30 * i, cy);
    await boxWhere(bubble, (b) => Math.abs(b.x - start.x - 30 * i) <= 1, `bubble at +${30 * i} px`);
    await drawn(page.mainFrame());
    await drawn(bubble);
  }
  await page.mouse.up();
  const moved = await box(bubble);
  expect(Math.abs(moved.x - start.x - 300)).toBeLessThanOrEqual(1);
  expect(Math.abs(moved.y - start.y)).toBeLessThanOrEqual(1);
  const saved = await pollUntil(
    () =>
      /** @type {Promise<any>} */ (
        h.sw.evaluate(async () => (await chrome.storage.local.get('bubble'))['bubble'] ?? null)
      ),
    { message: 'saved bubble' },
  );
  expect(Math.abs(saved.x - moved.x)).toBeLessThanOrEqual(1);

  // Next recording: the bubble comes back where it was left.
  await sendPage(h.sw, tabId, 'page/ui-unmount', { sessionId: SESSION_ID });
  await pollUntil(async () => !page.frames().some((f) => f.url().includes('bubble.html')), {
    message: 'unmounted',
  });
  await sendPage(h.sw, tabId, 'page/ui-mount', {
    sessionId: SESSION_ID,
    kind: 'video',
    countdown: false,
    pill: false,
    bubble: true,
  });
  const again = await extFrame(page, 'bubble');
  const restored = await boxWhere(again, (b) => b.width === 200, 'restored bubble');
  expect(Math.abs(restored.x - moved.x)).toBeLessThanOrEqual(1);
});

test('bubble keyboard: arrows move, + resizes, H hides, the pill shows it again (S-02 AC5)', async ({
  h,
  page,
}) => {
  await page.goto(`${h.origin}/bucket.html`);
  await mountUi(h, page);
  const bubble = await extFrame(page, 'bubble');
  const group = bubble.getByRole('group', { name: /^Camera bubble/ });
  await expect(group).toHaveAttribute(
    'aria-label',
    'Camera bubble. Arrow keys move it, plus and minus resize it, H hides it.',
  );
  const start = await boxWhere(bubble, (b) => b.width === 200, 'bubble M');
  await group.focus();
  await page.keyboard.press('ArrowRight');
  let b = await boxWhere(bubble, (x) => x.x !== start.x, 'moved 16');
  expect(b.x - start.x).toBe(16);
  await page.keyboard.press('Shift+ArrowRight');
  b = await boxWhere(bubble, (x) => x.x !== start.x + 16, 'moved 64');
  expect(b.x - start.x).toBe(80);
  await page.keyboard.press('+');
  b = await boxWhere(bubble, (x) => x.width === 280, 'size L');
  // It grows up and right from its bottom-left corner.
  expect(b.y + b.height).toBeCloseTo(start.y + start.height, 0);
  await page.keyboard.press('-');
  await boxWhere(bubble, (x) => x.width === 200, 'size M again');

  await page.keyboard.press('h');
  const [hide] = await pollUntil(async () => {
    const c = await messagesOfType(h.sw, 'off/command');
    return c.length ? c : null;
  }, { message: 'camera-hide' });
  expect(hide).toMatchObject({ command: 'camera-hide', reason: null });
  await pollUntil(async () => (await frameBox(bubble)) === null, { message: 'bubble hidden' });

  const pill = await extFrame(page, 'pill');
  await realClick(page, pill.getByRole('button', { name: 'Show camera' }));
  await boxWhere(bubble, (x) => x.width === 200, 'bubble shown');
});

test('bubble: "Change size" cycles S, M, L and the size is remembered', async ({ h, page }) => {
  await page.goto(`${h.origin}/bucket.html`);
  await mountUi(h, page, { pill: false });
  const bubble = await extFrame(page, 'bubble');
  await boxWhere(bubble, (b) => b.width === 200, 'bubble M');
  const resize = bubble.getByRole('button', { name: 'Change size' });
  await realClick(page, resize);
  await boxWhere(bubble, (b) => b.width === 280, 'L');
  await realClick(page, resize);
  await boxWhere(bubble, (b) => b.width === 140, 'S');
  // The size is saved a moment after the last change (debounced), and earlier changes are saved
  // too when the clicks are slower than that: wait for the last one, not for any save.
  const saved = await pollUntil(
    async () => {
      const size = await h.sw.evaluate(
        async () => /** @type {any} */ (await chrome.storage.local.get('bubble'))['bubble']?.size ?? null,
      );
      return size === 'S' ? size : null;
    },
    { message: 'saved size S' },
  );
  expect(saved).toBe('S');
});

test('bubble: hide and show while the camera is still opening are not lost', async ({ h, page }) => {
  // The camera never opens in this test (a permission prompt that nobody answers, or a slow device).
  await h.context.addInitScript(() => {
    if (location.pathname.endsWith('/bubble.html')) {
      navigator.mediaDevices.getUserMedia = () => new Promise(() => undefined);
    }
  });
  await page.goto(`${h.origin}/bucket.html`);
  await mountUi(h, page);
  const bubble = await extFrame(page, 'bubble');
  const group = bubble.getByRole('group', { name: /^Camera bubble/ });
  await boxWhere(bubble, (b) => b.width === 200, 'bubble M');
  await group.focus();
  await page.keyboard.press('h');
  await pollUntil(async () => (await frameBox(bubble)) === null, { message: 'bubble hidden' });
  // The service worker's copy of the state says "shown" again (the pill's button): the bubble follows.
  const pill = await extFrame(page, 'pill');
  await realClick(page, pill.getByRole('button', { name: 'Show camera' }));
  await boxWhere(bubble, (b) => b.width === 200, 'bubble shown again');
});

test('a frame opened outside the page host stays inert, even with the live session id in its URL (T-18)', async ({ h, page }) => {
  await page.goto(`${h.origin}/bucket.html`);
  await setRec(h.sw, recState());
  const url = await h.sw.evaluate(() => `${chrome.runtime.getURL('src/page/frames/pill.html')}#${'3f0c2a52-8a51-4c3e-9d7b-0a1b2c3d4e5f'}`);
  const ext = await h.context.newPage();
  await ext.goto(url);
  await ext.waitForTimeout(500);
  await expect(ext.locator('button')).toHaveCount(0);
  // A web page cannot load the frame at all (web-accessible only with a dynamic id).
  const loaded = await page.evaluate(async (u) => {
    const f = document.createElement('iframe');
    f.src = u;
    document.body.append(f);
    await new Promise((r) => setTimeout(r, 800));
    return f.contentWindow?.length ?? 0;
  }, url);
  expect(loaded).toBe(0);
  expect(await messagesOfType(h.sw, 'off/command')).toEqual([]);
});

// `allow="camera *"` on the bubble iframe: with `use_dynamic_url` the frame's origin is not its
// src origin, and `allow="camera"` (src only) leaves the camera blocked (checked: this test fails
// with it). See docs/threat-model.md T-18.
test('bubble: the camera plays inside the frame', async ({ h, page }) => {
  await page.goto(`${h.origin}/bucket.html`);
  await mountUi(h, page, { pill: false });
  const bubble = await extFrame(page, 'bubble');
  await expect
    .poll(() => bubble.evaluate(() => (document.querySelector('video')?.readyState ?? 0) >= 2), { timeout: 10_000 })
    .toBe(true);
});

// --- The page cannot take over Shuttle's frames (contracts.md 5.3) -------------------------------

/**
 * Navigates one of Shuttle's frames to `url` the way a hostile page would if it held the frame's
 * WindowProxy (it no longer can: see the next tests). Playwright navigates the frame directly;
 * for the frame it is the same: a second document loads into it.
 * @param {Frame} frame
 * @param {string} url
 */
async function hijack(frame, url) {
  await frame.goto(url, { waitUntil: 'commit' }).catch(() => undefined);
}

test('frames: layout messages posted to the host from a foreign document in the frame are ignored', async ({
  h,
  page,
}) => {
  await page.goto(`${h.origin}/bucket.html`);
  await mountUi(h, page, { pill: false });
  const bubble = await extFrame(page, 'bubble');
  const start = await boxWhere(bubble, (b) => b.width === 200, 'bubble M');
  // The foreign document asks to grow and move the moment it runs, with the exact messages the
  // old window.postMessage channel accepted, and with a few more shapes.
  const evil =
    'data:text/html,<script>' +
    "for (const m of [{shuttle:1,kind:'size',width:3000,height:3000},{shuttle:1,kind:'move',dx:600,dy:-300}," +
    "{v:1,target:'page',type:'page/frame-layout',sessionId:'" + SESSION_ID + "',frame:'bubble',op:'size',x:3000,y:3000}])" +
    "{parent.postMessage(m,'*');top.postMessage(m,'*');}</script>";
  await hijack(bubble, evil);
  // The host puts a fresh bubble back (see the next test); its box is where it was, same size.
  const fresh = await pollUntil(
    () => page.frames().find((f) => f.url().includes('/src/page/frames/bubble.html') && f !== bubble) ?? null,
    { message: 'fresh bubble frame' },
  );
  const after = await boxWhere(fresh, (b) => b.width === 200, 'fresh bubble M');
  expect(after).toMatchObject({ x: start.x, y: start.y, width: 200, height: 200 });
  expect(page.frames().some((f) => f.url().startsWith('data:'))).toBe(false);
});

test('frames: the page cannot reach a Shuttle frame, and a navigated frame is recreated by the host', async ({
  h,
  page,
}) => {
  await page.goto(`${h.origin}/bucket.html`);
  await page.evaluate(() => {
    const w = /** @type {any} */ (window);
    w.__shuttleSources = 0;
    window.addEventListener('message', (e) => {
      if (e.source && e.source !== window) w.__shuttleSources += 1;
    });
  });
  await mountUi(h, page, { bubble: false });
  const pill = await extFrame(page, 'pill');
  await expect(pill.getByRole('button', { name: 'Stop recording (Alt+Shift+R)' })).toBeVisible();
  const before = await box(pill);
  // The page has no way to the frame: it is not in window.frames (closed shadow root), and the
  // frames never post to the page's window, so no MessageEvent.source hands it over.
  expect(await page.evaluate(() => window.frames.length)).toBe(0);
  expect(await page.evaluate(() => /** @type {any} */ (window).__shuttleSources)).toBe(0);
  await hijack(pill, `${h.origin}/login.html?fake-pill`);
  // The page's document is gone and a fresh extension frame, live again, is in its place.
  const fresh = await pollUntil(
    () => {
      const frames = page.frames();
      if (frames.some((f) => f.url().includes('fake-pill'))) return null;
      return frames.find((f) => f.url().includes('/src/page/frames/pill.html')) ?? null;
    },
    { message: 'fake pill replaced by a fresh one' },
  );
  await expect(fresh.getByRole('button', { name: 'Stop recording (Alt+Shift+R)' })).toBeVisible();
  const after = await boxWhere(fresh, (b) => b.width > 1, 'fresh pill placed');
  expect(after.x).toBe(before.x);
  await realClick(page, fresh.getByRole('button', { name: 'Pause (Alt+Shift+P)' }));
  await pollUntil(async () => (await messagesOfType(h.sw, 'off/command')).some((m) => m.command === 'pause'), {
    message: 'fresh pill sends pause',
  });
});

test('frames: a frame outside the recorded tab gets no session from the service worker and stays inert', async ({
  h,
  page,
}) => {
  // The recorded tab.
  await page.goto(`${h.origin}/bucket.html`);
  await mountUi(h, page, { bubble: false });
  const live = await extFrame(page, 'pill');
  await expect(live.getByRole('button', { name: 'Stop recording (Alt+Shift+R)' })).toBeVisible();
  // Another tab gets a page host and a mount for the same session (as if a mount went astray).
  const other = await h.context.newPage();
  await other.goto(`${h.origin}/nav-b.html`);
  const otherTab = await tabIdOf(h.sw, other.url());
  await inject(h.sw, otherTab, { host: true });
  await sendPage(h.sw, otherTab, 'page/ui-mount', {
    sessionId: SESSION_ID,
    kind: 'video',
    countdown: false,
    pill: true,
    bubble: false,
  });
  const stray = await extFrame(other, 'pill');
  // The page also embeds Shuttle frames by the extension's static id (review PoC).
  await other.evaluate((id) => {
    for (const f of ['src/page/frames/pill.html', 'src/page/frames/bubble.html', 'src/popup/popup.html']) {
      const i = document.createElement('iframe');
      i.src = `chrome-extension://${id}/${f}`;
      i.allow = 'camera *';
      document.body.append(i);
    }
  }, h.extensionId);
  // The stray frame shows no controls and sends nothing: it asked for its session and was told
  // nothing. (A live pill shows its buttons well within this time; see above.)
  await other.waitForTimeout(1500);
  expect(await stray.evaluate(() => document.body.childElementCount), 'nothing rendered').toBe(0);
  await expect(stray.locator('button')).toHaveCount(0);
  const hellos = (await messages(h.sw)).filter((m) => m.msg?.type === 'sw/frame-hello');
  expect(hellos.length).toBeGreaterThanOrEqual(2);
  for (const f of other.frames()) {
    if (!f.url().startsWith('chrome-extension://')) continue;
    expect(await f.locator('button').count().catch(() => 0), f.url()).toBe(0);
  }
  expect(await messagesOfType(h.sw, 'off/command')).toEqual([]);
  expect((await messagesOfType(h.sw, 'sw/frame-layout')).length).toBeGreaterThan(0);
});

test('pill: Stop and Delete clicks on a hidden or covered pill do nothing; the keyboard still works', async ({
  h,
  page,
}) => {
  await page.goto(`${h.origin}/bucket.html`);
  await mountUi(h, page, { bubble: false });
  const pill = await extFrame(page, 'pill');
  const stop = pill.getByRole('button', { name: 'Stop recording (Alt+Shift+R)' });
  const del = pill.getByRole('button', { name: 'Delete recording' });
  await expect(stop).toBeVisible();
  expect(await pill.evaluate(() => 'isVisible' in IntersectionObserverEntry.prototype), 'IntersectionObserver v2').toBe(true);

  // 1. The page makes everything invisible.
  await page.evaluate(() => document.documentElement.style.setProperty('opacity', '0'));
  // IntersectionObserver v2 reports at most every 100 ms.
  await page.waitForTimeout(400);
  await realClick(page, del);
  await realClick(page, stop);
  await page.waitForTimeout(400);
  await expect(pill.getByText('Delete this recording?')).toHaveCount(0);
  expect(await messagesOfType(h.sw, 'off/command')).toEqual([]);

  // 2. The page lays an opaque box over the pill that lets clicks through.
  await page.evaluate(() => {
    document.documentElement.style.removeProperty('opacity');
    const cover = document.createElement('div');
    cover.style.cssText =
      'position:fixed;inset:0;background:#fff;z-index:2147483647;pointer-events:none';
    document.documentElement.append(cover);
  });
  await page.waitForTimeout(400);
  await realClick(page, stop);
  await page.waitForTimeout(400);
  expect(await messagesOfType(h.sw, 'off/command')).toEqual([]);

  // 3. Keyboard activation still works (the page cannot move focus to a control in the frame).
  await stop.focus();
  await page.keyboard.press('Enter');
  const sent = await pollUntil(async () => (await messagesOfType(h.sw, 'off/command'))[0], { message: 'stop by keyboard' });
  expect(sent).toMatchObject({ command: 'stop', reason: 'stopped' });
});

test('pill: only a press that began on the visible control counts, whatever the page does during it', async ({ h, page }) => {
  await page.goto(`${h.origin}/bucket.html`);
  const tabId = await mountUi(h, page, { kind: 'steps', bubble: false, rec: { kind: 'steps', source: null, micOn: false, cameraOn: false, stepCount: 0 } });
  const pill = await extFrame(page, 'pill');
  const finish = pill.getByRole('button', { name: 'Finish' });
  const sent = async () => (await messagesOfType(h.sw, 'off/command')).length;
  /** @param {import('@playwright/test').Locator} on */
  const over = async (on) => {
    for (let i = 0; i < 2; i += 1) {
      const b = /** @type {{ x: number, y: number, width: number, height: number }} */ (await on.boundingBox());
      await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 3 });
      await page.waitForTimeout(300);
    }
  };
  const cover = (/** @type {boolean} */ on) =>
    page.evaluate((show) => {
      document.querySelector('#cover')?.remove();
      if (!show) return;
      const el = document.createElement('div');
      el.id = 'cover';
      el.style.cssText = 'position:fixed;inset:0;background:#fff;z-index:2147483647;pointer-events:none';
      document.documentElement.append(el);
    }, on);
  await expect(finish).toBeVisible();

  // Covered when the press begins, and shown during it.
  await cover(true);
  await over(finish);
  await page.mouse.down();
  await cover(false);
  await page.waitForTimeout(500);
  await page.mouse.up();
  await page.waitForTimeout(300);
  expect(await sent(), 'covered at the press').toBe(0);

  // Transparent when the press begins, and shown during it.
  await page.evaluate(() => document.documentElement.style.setProperty('opacity', '0'));
  await page.waitForTimeout(300);
  await page.mouse.down();
  await page.evaluate(() => document.documentElement.style.removeProperty('opacity'));
  await page.waitForTimeout(500);
  await page.mouse.up();
  await page.waitForTimeout(300);
  expect(await sent(), 'transparent at the press').toBe(0);

  // Hidden by Shuttle for a picture when the press begins: the person sees the page there.
  await sendPage(h.sw, tabId, 'page/ui-shot', { sessionId: SESSION_ID, hidden: true });
  await page.waitForTimeout(300);
  await page.mouse.down();
  await sendPage(h.sw, tabId, 'page/ui-shot', { sessionId: SESSION_ID, hidden: false });
  await page.waitForTimeout(500);
  await page.mouse.up();
  await page.waitForTimeout(300);
  expect(await sent(), 'hidden for a picture at the press').toBe(0);

  // Begun on something else in the pill, let go on Finish (Chrome sends Finish no click then).
  await over(pill.getByText('Capturing steps · 0'));
  await page.mouse.down();
  await over(finish);
  await page.mouse.up();
  await page.waitForTimeout(300);
  expect(await sent(), 'begun somewhere else').toBe(0);

  // Held for long, and covered when it ends.
  await over(finish);
  await page.mouse.down();
  await cover(true);
  await page.waitForTimeout(1300);
  await page.mouse.up();
  await page.waitForTimeout(300);
  expect(await sent(), 'covered at the end of a long press').toBe(0);
  await cover(false);
  await page.waitForTimeout(300);

  // Visible when a normal press begins, hidden for a picture during it.
  await page.mouse.down();
  await sendPage(h.sw, tabId, 'page/ui-shot', { sessionId: SESSION_ID, hidden: true });
  await page.waitForTimeout(250);
  await page.mouse.up();
  expect(await pollUntil(async () => (await messagesOfType(h.sw, 'off/command'))[0], { message: 'finish' })).toMatchObject({ command: 'stop', reason: 'stopped' });
});
