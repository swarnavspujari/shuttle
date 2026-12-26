// @ts-check
/**
 * "Send link" for a video recorded while no server was connected, against the real server code
 * (`server/test/node-host.js`): record a tab with no server, connect one on the setup page, click
 * Send link on the review page, see the progress and the link copied, and watch the link in a fresh
 * browser: the video plays at the recorded length and the transcript (made from the saved file)
 * arrives. Then Cancel while the server cannot be reached, and Send link from the library.
 */

import { chromium } from '@playwright/test';
import { startFakeServer } from './fake-server.mjs';
import { browserChoice, expect, test } from './fixtures.js';
import { ask, openSender, tabIdOf, tabOptions, videoRecord, waitForRec } from './recorder-driver.js';
import { delay, pollUntil } from './util.js';

/** @typedef {import('@playwright/test').Page} Page */
/** @typedef {import('@playwright/test').BrowserContext} BrowserContext */

/**
 * The server's test host, loaded by URL so the extension's type check does not pull in the server
 * code. Small parts, so even a short video is sent in several of them.
 * @returns {Promise<any>}
 */
async function startServer() {
  const { startTestServer } = await import(String(new URL('../server/test/node-host.js', import.meta.url)));
  return startTestServer({ port: 0, minPartSize: 64 * 1024 });
}

/**
 * Records a few seconds of a tab that plays a tone, with no server set up.
 * @param {BrowserContext} context
 * @param {import('@playwright/test').Worker} serviceWorker
 * @param {Page} popup
 * @param {string} origin The fake page server.
 * @returns {Promise<string>} The video id.
 */
async function recordWithoutServer(context, serviceWorker, popup, origin) {
  const page = await context.newPage();
  await page.goto(`${origin}/fixture/tab.html`);
  await page.mouse.click(5, 5);
  await page.evaluate(() => /** @type {any} */ (window).resumeAudio?.());
  const tabId = await tabIdOf(serviceWorker, `${origin}/fixture/`);
  const { sessionId, videoId } = await ask(popup, 'sw', 'sw/rec-start', { options: tabOptions(), tabId, streamId: null });
  await waitForRec(popup, (r) => r?.state === 'recording', 'recording');
  await delay(4000);
  await ask(popup, 'offscreen', 'off/command', { sessionId, command: 'stop', reason: 'stopped' });
  await waitForRec(popup, (r) => r === null, 'idle');
  await pollUntil(async () => ((await videoRecord(popup, videoId))?.state === 'ready' ? true : null), { timeoutMs: 20_000, message: 'saved' });
  return videoId;
}

/**
 * Connects Shuttle to a server on the real setup page.
 * @param {BrowserContext} context
 * @param {string} extensionId
 * @param {{ origin: string, ownerKey: string }} server
 */
async function connect(context, extensionId, server) {
  const setup = await context.newPage();
  await setup.goto(`chrome-extension://${extensionId}/src/setup/setup.html`);
  await setup.getByLabel('Server address').fill(server.origin);
  await setup.locator('#setup-key').fill(server.ownerKey);
  await setup.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(setup.locator('[data-live="polite"]')).toHaveText('Connected', { timeout: 15_000 });
  await setup.close();
}

/** @param {Page} popup @param {string} videoId */
const jobsOf = (popup, videoId) =>
  popup.evaluate(
    async (id) => JSON.stringify((await (await import(chrome.runtime.getURL('src/store/db.js'))).listJobs(id)).map((/** @type {any} */ j) => [j.type, j.state, j.error?.code])),
    videoId,
  );

test('record without a server, connect one, Send link: progress, link copied, plays, transcript', async ({ context, extensionId, serviceWorker }) => {
  test.setTimeout(180_000);
  const server = await startServer();
  const pages = await startFakeServer();
  /** @type {import('@playwright/test').Browser|null} */
  let viewer = null;
  try {
    const popup = await openSender(context, extensionId, 'popup');
    const videoId = await recordWithoutServer(context, serviceWorker, popup, pages.origin);
    const recorded = /** @type {Record<string, any>} */ (await videoRecord(popup, videoId));
    expect(recorded.remote).toBeNull();
    expect(recorded.transcript.wanted).toBe(false);

    await connect(context, extensionId, server);

    const review = await context.newPage();
    await review.goto(`chrome-extension://${extensionId}/src/review/review.html?id=${videoId}`);
    await review.waitForSelector('html[data-ready]');
    const sendBtn = review.getByRole('button', { name: 'Send link' });
    await expect(sendBtn).toBeVisible();
    await expect(review.locator('.rv-status')).toHaveText('Not sent');
    await expect(review.getByRole('button', { name: 'Copy link' })).toBeHidden();
    await expect(review.getByText('Send the link to get a transcript.')).toBeVisible();

    // Every text the status line shows from now on.
    await review.evaluate(() => {
      const line = /** @type {HTMLElement} */ (document.querySelector('.rv-status'));
      const seen = /** @type {string[]} */ ([]);
      /** @type {any} */ (window).statusSeen = seen;
      new MutationObserver(() => seen.push(line.textContent ?? '')).observe(line, { childList: true, subtree: true, characterData: true });
    });
    await review.bringToFront();
    await sendBtn.click();
    await expect(review.getByRole('status').filter({ hasText: 'Link copied. Paste it anywhere.' })).toBeVisible({ timeout: 60_000 }).catch(async (e) => {
      console.log('JOBS', await jobsOf(popup, videoId));
      throw e;
    });
    const seen = /** @type {string[]} */ (await review.evaluate(() => /** @type {any} */ (window).statusSeen));
    console.log(`status: ${JSON.stringify([...new Set(seen)])}`);
    expect(seen.some((t) => t.includes('Sending to your server…'))).toBe(true);
    await expect(review.locator('.rv-status')).toContainText('Sent');
    await expect(review.getByRole('button', { name: 'Send link' })).toBeHidden();
    await expect(review.getByRole('button', { name: 'Cancel sending' })).toBeHidden();

    const sent = /** @type {Record<string, any>} */ (await videoRecord(popup, videoId));
    const link = /** @type {string} */ (sent.remote.link);
    expect(link.startsWith(`${server.origin}/v/`)).toBe(true);
    // The clipboard is read from a test page (Shuttle itself never reads it).
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: pages.origin });
    const reader = await context.newPage();
    await reader.goto(`${pages.origin}/fixture/blank.html`);
    expect(await reader.evaluate(() => navigator.clipboard.readText())).toBe(link);

    // The transcript was made from the saved file and written by the server.
    await pollUntil(async () => {
      const row = await server.db.prepare('SELECT has_transcript AS t FROM videos WHERE id = ?').bind(videoId).first();
      return row && row['t'] ? row : null;
    }, { timeoutMs: 60_000, message: 'transcript on the server' }).catch(async (e) => {
      console.log('JOBS', await jobsOf(popup, videoId));
      throw e;
    });
    const local = /** @type {Record<string, any>} */ (await videoRecord(popup, videoId));
    expect(local.transcript.wanted).toBe(true);
    expect(local.transcript.total).toBeGreaterThanOrEqual(1);

    // --- watch the link in a fresh browser ---
    viewer = await chromium.launch({ ...browserChoice(), headless: true });
    const watch = await viewer.newPage();
    await watch.goto(link);
    const video = watch.locator('video');
    await expect(video).toBeVisible({ timeout: 20_000 });
    const played = await watch.evaluate(async () => {
      const v = /** @type {HTMLVideoElement} */ (document.querySelector('video'));
      v.muted = true;
      if (v.readyState < 1) await new Promise((r) => v.addEventListener('loadedmetadata', r, { once: true }));
      const duration = v.duration;
      await v.play();
      await new Promise((r) => setTimeout(r, 500));
      return { duration, at: v.currentTime, playing: !v.paused };
    });
    console.log(`viewer: ${JSON.stringify(played)}; recorded ${recorded.durationMs} ms`);
    expect(Math.abs(played.duration * 1000 - recorded.durationMs)).toBeLessThan(500);
    expect(played.at).toBeGreaterThan(0);
    expect(played.playing).toBe(true);
    // No steps, so the page has no tabs: the transcript is its own region.
    await expect(watch.getByRole('region', { name: 'Transcript', exact: true })).toContainText('So today I am going to show you.');
  } finally {
    await viewer?.close();
    await pages.stop();
    await server.stop();
  }
});

test('Cancel while the server cannot be reached, then Send link from the library', async ({ context, extensionId, serviceWorker }) => {
  test.setTimeout(180_000);
  const server = await startServer();
  const pages = await startFakeServer();
  try {
    const popup = await openSender(context, extensionId, 'popup');
    const videoId = await recordWithoutServer(context, serviceWorker, popup, pages.origin);
    await connect(context, extensionId, server);
    await server.setOffline(true);

    const review = await context.newPage();
    await review.goto(`chrome-extension://${extensionId}/src/review/review.html?id=${videoId}`);
    await review.waitForSelector('html[data-ready]');
    await review.getByRole('button', { name: 'Send link' }).click();
    // It cannot reach the server: it says so, with Try again, and the send can be cancelled.
    await expect(review.getByText("Can't reach your server. Shuttle keeps trying.")).toBeVisible({ timeout: 30_000 });
    await expect(review.getByRole('button', { name: 'Try again' })).toBeVisible();
    await expect(review.locator('.rv-status')).toContainText('Waiting for your server…');
    await review.getByRole('button', { name: 'Cancel sending' }).click();
    await expect(review.getByRole('status').filter({ hasText: 'Sending stopped. The video is still on this computer.' })).toBeVisible({ timeout: 30_000 });
    await expect(review.getByRole('button', { name: 'Send link' })).toBeVisible();
    await expect(review.getByText("Can't reach your server. Shuttle keeps trying.")).toBeHidden();
    const cancelled = /** @type {Record<string, any>} */ (await videoRecord(popup, videoId));
    expect(cancelled.remote).toBeNull();
    expect(JSON.parse(await jobsOf(popup, videoId)).some((/** @type {any[]} */ j) => j[0] === 'create-remote')).toBe(false);
    await review.close();

    // Back online: Send link from the library card's menu.
    await server.setOffline(false);
    const library = await context.newPage();
    await library.goto(`chrome-extension://${extensionId}/src/library/library.html`);
    await library.waitForSelector('html[data-ready]');
    const cardEl = library.locator(`[data-id="${videoId}"]`);
    await expect(cardEl).toContainText('Kept on this computer', { timeout: 60_000 });
    await cardEl.getByRole('button', { name: /^More actions for/ }).click();
    await library.getByRole('menuitem', { name: 'Send link' }).click();
    await expect(library.getByRole('status').filter({ hasText: 'Link copied. Paste it anywhere.' })).toBeVisible({ timeout: 60_000 }).catch(async (e) => {
      console.log('JOBS', await jobsOf(popup, videoId));
      throw e;
    });
    await expect(cardEl.getByRole('button', { name: 'Copy link' })).toBeVisible();
    const row = await server.db.prepare('SELECT id FROM videos WHERE id = ?').bind(videoId).first();
    expect(row?.['id']).toBe(videoId);
  } finally {
    await pages.stop();
    await server.stop();
  }
});
