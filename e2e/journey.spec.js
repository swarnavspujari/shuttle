// @ts-check
/**
 * One true end-to-end run against the real server code (`server/test/node-host.js`: the
 * Worker's `handle()` with in-memory R2, D1 on node:sqlite and a fake Workers AI): set up the
 * server through the setup page, record a tab with steps (click, typing in a normal and a password
 * field, a navigation), Stop, the review page opens with the link copied, trim 1 s off the start,
 * set a password, and watch the link in a fresh browser: password gate, playback and seeking, the
 * transcript and the steps with screenshots. The typed password is nowhere; "Copy for AI" is the
 * Pattern's text.
 */

import { chromium } from '@playwright/test';
import { startFakeServer } from './fake-server.mjs';
import { browserChoice, expect, test } from './fixtures.js';
import { ask, openSender, tabIdOf, videoRecord, waitForRec } from './recorder-driver.js';
import { delay, pollUntil } from './util.js';

const SECRET = 'hunter22secret';

/**
 * The server's test host, loaded by URL so the extension's type check does not pull in the
 * server code (it has its own checks in server/).
 * @returns {Promise<any>}
 */
async function startServer() {
  const { startTestServer } = await import(String(new URL('../server/test/node-host.js', import.meta.url)));
  return startTestServer({ port: 0 });
}

test('set up, record with steps, stop, trim, password, watch the link', async ({ context, extensionId, serviceWorker }) => {
  test.setTimeout(240_000);
  const server = await startServer();
  const pages = await startFakeServer();
  /** @type {import('@playwright/test').Browser|null} */
  let viewer = null;
  try {
    // --- set up the server (the real setup page and src/net) ---
    const setup = await context.newPage();
    await setup.goto(`chrome-extension://${extensionId}/src/setup/setup.html`);
    await setup.getByLabel('Server address').fill(server.origin);
    await setup.locator('#setup-key').fill(server.ownerKey);
    await setup.getByRole('button', { name: 'Connect', exact: true }).click();
    await expect(setup.locator('[data-live="polite"]')).toHaveText('Connected', { timeout: 15_000 });

    const popup = await openSender(context, extensionId, 'popup');
    await popup.evaluate(async () => {
      const { saveSettings } = await import(chrome.runtime.getURL('src/shared/settings.js'));
      await saveSettings({ source: 'tab', cameraOn: false, micOn: false, tabAudio: true, captureSteps: true, countdown: false, copyLinkOnStop: true });
    });

    // --- record a tab with steps ---
    const page = await context.newPage();
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto(`${pages.origin}/pages/login.html`);
    const tabId = await tabIdOf(serviceWorker, `${pages.origin}/pages/login.html`);
    const options = await popup.evaluate(async () => {
      const s = await import(chrome.runtime.getURL('src/shared/settings.js'));
      return s.toRecOptions(await s.loadSettings(), 'video');
    });
    const { sessionId, videoId } = await ask(popup, 'sw', 'sw/rec-start', { options, tabId, streamId: null });
    const started = /** @type {Record<string, any>} */ (await waitForRec(popup, (r) => r?.state === 'recording' && r.server === 'sending', 'recording and sending'));
    const link = /** @type {string} */ (started.link);
    expect(link.startsWith(`${server.origin}/v/`)).toBe(true);
    await pollUntil(() => page.frames().some((f) => f.url().includes('pill.html')), { message: 'pill' });
    // After the first second, which is trimmed off below: a step is cut with the moment it was typed.
    await delay(1600);
    await page.locator('#note').click();
    await page.keyboard.type('Ship it on Monday');
    await delay(500);
    await page.locator('#password').click();
    await page.keyboard.type(SECRET);
    await delay(500);
    await page.locator('#login').click();
    await delay(600);
    await page.goto(`${pages.origin}/pages/bucket.html`);
    await waitForRec(popup, (r) => (r?.stepCount ?? 0) >= 4, 'four steps (with the navigation)', 15_000);
    await delay(1500);
    await ask(popup, 'offscreen', 'off/command', { sessionId, command: 'stop', reason: 'stopped' });
    await waitForRec(popup, (r) => r === null, 'idle');

    // --- review: link copied, trim 1 s, password ---
    const review = await pollUntil(() => context.pages().find((p) => p.url().includes(`review.html?id=${videoId}`)), { message: 'review tab' });
    await expect(review.getByRole('status').filter({ hasText: 'Link copied. Paste it anywhere.' })).toBeVisible({ timeout: 15_000 });
    // The clipboard is read from a test page (Shuttle itself never reads it).
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: pages.origin });
    const reader = await context.newPage();
    await reader.goto(`${pages.origin}/fixture/blank.html`);
    const clipboard = () => reader.evaluate(() => navigator.clipboard.readText());
    expect(await clipboard()).toBe(link);
    await review.bringToFront();

    const recorded = /** @type {Record<string, any>} */ (await videoRecord(popup, videoId));
    await review.getByRole('slider', { name: 'Start of video' }).focus();
    await review.keyboard.press('Shift+ArrowRight');
    await expect(review.locator('.rv-save-status')).toHaveText('Changes saved. The link shows the trimmed video.', { timeout: 90_000 }).catch(async (e) => {
      console.log('JOBS', await popup.evaluate(async (id) => JSON.stringify((await (await import(chrome.runtime.getURL('src/store/db.js'))).listJobs(id)).map((/** @type {any} */ j) => [j.type, j.state, j.error])), videoId));
      throw e;
    });

    await review.getByRole('button', { name: 'Link settings' }).click();
    const sheet = review.getByRole('dialog', { name: 'Link settings' });
    await sheet.getByRole('switch', { name: 'Require a password' }).check();
    const password = await sheet.getByRole('textbox', { name: 'Password' }).inputValue();
    expect(password.length).toBeGreaterThanOrEqual(8);
    await pollUntil(async () => (await server.db.prepare('SELECT password_verifier AS v FROM videos WHERE id = ?').bind(videoId).first())?.['v'], {
      timeoutMs: 30_000,
      message: 'password on the server',
    });
    await review.keyboard.press('Escape');

    // Everything sent: the trimmed media, transcript, pattern.
    await pollUntil(async () => {
      const row = await server.db.prepare('SELECT has_pattern AS p, has_transcript AS t, duration_ms AS d FROM videos WHERE id = ?').bind(videoId).first();
      return row && row['p'] && row['t'] && Math.abs(Number(row['d']) - (recorded.durationMs - 1000)) < 300 ? row : null;
    }, { timeoutMs: 60_000, message: 'trimmed media, transcript and pattern on the server' });

    // --- watch the link in a fresh browser ---
    viewer = await chromium.launch({ ...browserChoice(), headless: true });
    const watch = await viewer.newPage();
    await watch.goto(link);
    await expect(watch.getByRole('heading', { name: 'This video needs a password' })).toBeVisible();
    await watch.locator('#gate-password').fill(password);
    await watch.getByRole('button', { name: 'Watch video' }).click();
    const video = watch.locator('video');
    await expect(video).toBeVisible({ timeout: 20_000 });
    const played = await watch.evaluate(async () => {
      const v = /** @type {HTMLVideoElement} */ (document.querySelector('video'));
      v.muted = true;
      if (v.readyState < 1) await new Promise((r) => v.addEventListener('loadedmetadata', r, { once: true }));
      const duration = v.duration;
      v.currentTime = duration / 2;
      await new Promise((r) => v.addEventListener('seeked', r, { once: true }));
      await v.play();
      await new Promise((r) => setTimeout(r, 500));
      return { duration, at: v.currentTime, playing: !v.paused };
    });
    console.log(`viewer: ${JSON.stringify(played)}; recorded ${recorded.durationMs} ms`);
    expect(Math.abs(played.duration * 1000 - (recorded.durationMs - 1000))).toBeLessThan(500);
    expect(played.at).toBeGreaterThan(played.duration / 2 - 0.5);
    expect(played.playing).toBe(true);

    await watch.getByRole('tab', { name: /Transcript/ }).click();
    await expect(watch.locator('#panel-transcript')).toContainText('So today I am going to show you.'); // the fake AI's first cue (its second starts after the end)
    await watch.getByRole('tab', { name: /Steps/ }).click();
    const panel = watch.locator('#panel-steps');
    await expect(panel).toContainText('Type the password in the "Password" field.');
    const images = await panel.locator('img').evaluateAll((list) => list.map((i) => /** @type {HTMLImageElement} */ (i).naturalWidth));
    expect(images.length).toBeGreaterThanOrEqual(3);
    expect(images.every((w) => w > 0)).toBe(true);

    // --- the password typed during the recording is nowhere ---
    const base = link.replace(/\/$/, '');
    for (const name of ['pattern.json', 'pattern.md', 'ai.md', 'transcript.json']) {
      const r = await watch.request.get(`${base}/${name}`);
      expect(r.status(), name).toBe(200);
      expect(await r.text(), name).not.toContain(SECRET);
    }
    const local = await popup.evaluate(async (id) => JSON.stringify(await (await import(chrome.runtime.getURL('src/store/db.js'))).getSteps(id)), videoId);
    expect(local).not.toContain(SECRET);

    // --- Copy for AI is the Pattern's text (the same ai.md the link serves) ---
    await review.getByRole('tab', { name: /Steps/ }).click();
    await review.getByRole('button', { name: 'Copy for AI' }).click();
    const pattern = /** @type {{ steps: { instruction: string }[] }} */ (await (await watch.request.get(`${base}/pattern.json`)).json());
    const copied = await pollUntil(async () => {
      const t = await clipboard();
      return t.includes(pattern.steps[0]?.instruction ?? '#') ? t : null;
    }, { message: 'Copy for AI text' });
    for (const step of pattern.steps) expect(copied).toContain(step.instruction);
    // (The system clipboard on Windows turns line ends into CRLF.)
    expect(copied.replace(/\r\n/g, '\n')).toBe(await (await watch.request.get(`${base}/ai.md`)).text());
  } finally {
    await viewer?.close();
    await pages.stop();
    await server.stop();
  }
});
