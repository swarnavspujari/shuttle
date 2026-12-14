// @ts-check
/**
 * Recording length: the file holds only what the timer covered. With the countdown on, the clock
 * and the file start when the countdown ends, nothing before it; at Stop the timer, the stored
 * duration and the file's own duration agree within 0.3 s.
 */

import { startFakeServer } from './fake-server.mjs';
import { expect, test } from './fixtures.js';
import { ask, inspectMedia, openSender, recState, tabIdOf, tabOptions, videoRecord, waitForRec } from './recorder-driver.js';
import { delay, pollUntil } from './util.js';

/** @type {import('./fake-server.mjs').FakeServer} */
let server;
test.beforeAll(async () => {
  server = await startFakeServer();
});
test.afterAll(async () => {
  await server.stop();
});

/**
 * What the controls show: the active time plus the time since the last tick (as the pill and the
 * popup count it).
 * @param {Record<string, any>} rec
 * @param {number} now
 */
const timerMs = (rec, now) => rec.activeMs + (rec.state === 'recording' ? now - rec.clockAt : 0);

test('the file holds only the time the timer counted, after the countdown, within 0.3 s', async ({ context, extensionId, serviceWorker }) => {
  test.setTimeout(90_000);
  const page = await context.newPage();
  await page.goto(`${server.origin}/fixture/tab.html`);
  const tabId = await tabIdOf(serviceWorker, `${server.origin}/fixture/tab.html`);
  const popup = await openSender(context, extensionId, 'popup');
  await page.bringToFront();

  const clicked = Date.now();
  const { sessionId, videoId } = await ask(popup, 'sw', 'sw/rec-start', { options: tabOptions({ countdown: true }), tabId, streamId: null });
  // The countdown runs in the page; the timer does not run during it.
  const during = /** @type {Record<string, any>} */ (await waitForRec(popup, (r) => r?.state === 'countdown', 'countdown'));
  expect(timerMs(during, Date.now())).toBe(0);
  const recording = /** @type {Record<string, any>} */ (await pollUntil(async () => {
    const r = await recState(popup);
    return r?.state === 'recording' ? r : null;
  }, { timeoutMs: 15_000, intervalMs: 20, message: 'recording after the countdown' }));
  const seen = Date.now();
  // The clock starts when the countdown ends, not at the click.
  const startedAfterClick = recording.startedAt - clicked;
  console.log(`click → recording: ${startedAfterClick} ms (state seen after ${seen - clicked} ms); timer then ${timerMs(recording, seen)} ms`);
  expect(startedAfterClick).toBeGreaterThan(2500);
  expect(timerMs(recording, seen)).toBeLessThan(400);

  await delay(1500);
  const mid = /** @type {Record<string, any>} */ (await recState(popup));
  const midNow = Date.now();
  console.log(`after 1.5 s: timer ${timerMs(mid, midNow)} ms, real ${midNow - recording.startedAt} ms`);
  expect(Math.abs(timerMs(mid, midNow) - (midNow - recording.startedAt))).toBeLessThan(300);

  await delay(3500);
  const last = /** @type {Record<string, any>} */ (await recState(popup));
  const atStop = timerMs(last, Date.now());
  await ask(popup, 'offscreen', 'off/command', { sessionId, command: 'stop', reason: 'stopped' });
  await waitForRec(popup, (r) => r === null, 'idle');
  const rec = /** @type {Record<string, any>} */ (await videoRecord(popup, videoId));
  const media = await inspectMedia(popup, videoId);
  console.log(`timer at stop ${atStop} ms, stored ${rec.durationMs} ms, file ${Math.round(media.durationS * 1000)} ms`);
  expect(Math.abs(rec.durationMs - atStop)).toBeLessThan(300);
  expect(Math.abs(media.durationS * 1000 - atStop)).toBeLessThan(300);
  expect(Math.abs(media.durationS * 1000 - 5000)).toBeLessThan(600);
});
