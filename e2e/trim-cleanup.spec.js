// @ts-check
/**
 * T-15 against the real server code (`server/test/node-host.js`): a tab recording streams to the
 * server, so the link plays the untrimmed copy. The first trim in the review page hides the link
 * at once ("almost ready") and says once that earlier viewers may have seen the whole video.
 * After the trimmed file is sent and published, what the server holds is listed: one media object
 * (the streamed copy is gone), a new poster, and no step, picture, typed value or transcript line
 * from the trimmed part. Then a kept step is deleted: the next publish drops it and its picture,
 * and after the undo time its row and picture are gone from this computer too.
 */

import { createHash } from 'node:crypto';
import { startFakeServer } from './fake-server.mjs';
import { expect, test } from './fixtures.js';
import { ask, openSender, tabIdOf, videoRecord, waitForRec } from './recorder-driver.js';
import { delay, pollUntil } from './util.js';

const CUT_WORDS = 'Cut-only words 4417';
const CUT_CUE = 'So today I am going to show you'; // the fake AI's first cue, 0-2.4 s of the recording
const NOTICE = 'Anyone who opened this link before your trim may have seen the whole video.';

/** @returns {Promise<any>} The server's test host (loaded by URL, like journey.spec.js). */
async function startServer() {
  const { startTestServer } = await import(String(new URL('../server/test/node-host.js', import.meta.url)));
  return startTestServer({ port: 0 });
}

/** @param {Uint8Array} b */
const sha = (b) => createHash('sha256').update(b).digest('hex');

test('a trim hides the shared link at once, and nothing from the cut part or a deleted step stays on the server (T-15)', async ({ context, extensionId, serviceWorker }) => {
  test.setTimeout(240_000);
  const server = await startServer();
  const pages = await startFakeServer();
  try {
    /** @param {string} prefix @returns {Promise<string[]>} */
    const keys = async (prefix) => (await server.r2.list({ prefix })).objects.map((/** @type {{ key: string }} */ o) => o.key);
    /** @param {string} key @returns {Promise<Uint8Array|null>} */
    const object = async (key) => {
      const o = await server.r2.get(key);
      return o ? new Uint8Array(await o.arrayBuffer()) : null;
    };
    /** @param {string} key */
    const text = async (key) => new TextDecoder().decode((await object(key)) ?? new Uint8Array());
    /** @param {string} id */
    const row = (id) => server.db.prepare('SELECT status, media_key, duration_ms FROM videos WHERE id = ?').bind(id).first();

    const popup = await openSender(context, extensionId, 'popup');
    await popup.evaluate(async ({ origin, key }) => {
      const { saveServer } = await import(chrome.runtime.getURL('src/net/server-config.js'));
      await saveServer(origin, key);
      const { saveSettings } = await import(chrome.runtime.getURL('src/shared/settings.js'));
      await saveSettings({ source: 'tab', cameraOn: false, micOn: false, tabAudio: true, captureSteps: true, countdown: false, copyLinkOnStop: false });
    }, { origin: server.origin, key: server.ownerKey });

    // --- record: a typed note early (to be trimmed away), then "Log in" and a navigation ---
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
    await pollUntil(() => page.frames().some((f) => f.url().includes('pill.html')), { message: 'pill' });
    await delay(300);
    await page.locator('#note').click();
    await page.keyboard.type(CUT_WORDS);
    await page.keyboard.press('Tab');
    await delay(3000);
    await page.locator('#login').click();
    await delay(600);
    await page.goto(`${pages.origin}/pages/bucket.html`);
    await waitForRec(popup, (r) => (r?.stepCount ?? 0) >= 3, 'three steps', 15_000);
    await delay(1500);
    await ask(popup, 'offscreen', 'off/command', { sessionId, command: 'stop', reason: 'stopped' });
    await waitForRec(popup, (r) => r === null, 'idle');
    const review = await pollUntil(() => context.pages().find((p) => p.url().includes(`review.html?id=${videoId}`)), { message: 'review tab' });
    await review.waitForSelector('html[data-ready]');

    // Everything after Stop is sent (live copy, tidy re-send, transcript, Pattern, poster).
    await pollUntil(async () => {
      const jobs = await popup.evaluate(async (id) => (await (await import(chrome.runtime.getURL('src/store/db.js'))).listJobs(id)).map((/** @type {any} */ j) => j.state), videoId);
      const r = await row(videoId);
      const files = await keys(`videos/${videoId}/files/`);
      return jobs.length > 0 && jobs.every((/** @type {string} */ s) => s === 'done') && r?.['status'] === 'ready' && files.includes(`videos/${videoId}/files/pattern.json`) && files.includes(`videos/${videoId}/files/poster.webp`);
    }, { timeoutMs: 60_000, message: 'the video, transcript and Pattern on the server' });
    const before = new Set(await keys(`videos/${videoId}/`));
    const mediaBefore = [...before].filter((k) => k.includes('/media/'));
    const posterBefore = sha(/** @type {Uint8Array} */ (await object(`videos/${videoId}/files/poster.webp`)));
    expect(await text(`videos/${videoId}/files/transcript.json`)).toContain(CUT_CUE);

    /** @type {Record<string, any>[]} */
    const steps = await popup.evaluate(async (id) => (await import(chrome.runtime.getURL('src/store/db.js'))).getSteps(id), videoId);
    const recorded = /** @type {Record<string, any>} */ (await videoRecord(popup, videoId));
    const cutSteps = steps.filter((s) => s['target']?.name === 'Note' || String(s['value'] ?? '').includes('Cut-only'));
    expect(cutSteps.length, JSON.stringify(steps.map((s) => [s['action'], s['timestampMs'], s['target']?.name]))).toBeGreaterThan(0);
    const lastCut = Math.max(...cutSteps.map((s) => Number(s['timestampMs'])));
    const trimMs = Math.max(2500, Math.ceil((lastCut + 150) / 100) * 100);
    const kept = steps.filter((s) => Number(s['timestampMs']) >= trimMs);
    expect(kept.length).toBeGreaterThan(0);
    expect(steps.filter((s) => Number(s['timestampMs']) < trimMs).map((s) => s['id'])).toEqual(cutSteps.map((s) => s['id']));
    /** @param {Record<string, any>} s */
    const shotHash = (s) =>
      popup.evaluate(async ({ id, file }) => {
        const opfs = await import(chrome.runtime.getURL('src/store/opfs.js'));
        const f = file ? await opfs.getFile(id, `steps/${file}`) : null;
        if (!f) return null;
        const d = await crypto.subtle.digest('SHA-256', await f.arrayBuffer());
        return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
      }, { id: videoId, file: s['shotFile'] ?? null });
    const cutShots = (await Promise.all(cutSteps.map(shotHash))).filter((h) => h !== null);

    // --- the first trim: the link is hidden at once, and the page says so ---
    const start = review.getByRole('slider', { name: 'Start of video' });
    await start.focus();
    for (let i = 0; i < Math.floor(trimMs / 1000); i++) await review.keyboard.press('Shift+ArrowRight');
    for (let i = 0; i < Math.round((trimMs % 1000) / 100); i++) await review.keyboard.press('ArrowRight');
    await pollUntil(async () => (await row(videoId))?.['status'] === 'processing', { timeoutMs: 1500, message: 'the link hidden at the first trim' });
    const hidden = await fetch(link);
    expect(await hidden.text()).toContain('This video is almost ready');
    expect((await fetch(`${link}/media`)).status).toBe(503);
    await expect(review.getByText(NOTICE)).toBeVisible();
    await expect(review.getByText(NOTICE)).toHaveCount(1);

    // --- after the trimmed file is sent and published: what the server holds ---
    await expect(review.locator('.rv-save-status')).toHaveText('Changes saved. The link shows the trimmed video.', { timeout: 90_000 });
    // The Pattern's steps: the kept ones without a navigation the step before caused.
    const expectedIds = /** @type {string[]} */ (await popup.evaluate(async ({ id, ids }) => {
      const db = await import(chrome.runtime.getURL('src/store/db.js'));
      const { patternSteps } = await import(chrome.runtime.getURL('src/lib/pattern.js'));
      const rec = await db.getVideo(id);
      const all = (await db.getSteps(id)).filter((/** @type {any} */ s) => ids.includes(s.id));
      return patternSteps({ ...rec, edits: null }, all).map((/** @type {any} */ s) => s.id);
    }, { id: videoId, ids: kept.map((s) => s['id']) }));
    expect(expectedIds.length).toBeGreaterThan(0);
    /** @type {{ steps: { id: string, screenshot: string|null }[] }} */
    const pattern = await pollUntil(async () => {
      const p = JSON.parse(await text(`videos/${videoId}/files/pattern.json`));
      return p.steps.map((/** @type {any} */ s) => s.id).join() === expectedIds.join() ? p : null;
    }, { timeoutMs: 60_000, message: 'the Pattern without the trimmed steps' });
    await pollUntil(async () => !(await text(`videos/${videoId}/files/transcript.json`)).includes(CUT_CUE), { timeoutMs: 30_000, message: 'the transcript without the trimmed part' });
    await pollUntil(async () => (await row(videoId))?.['status'] === 'ready', { timeoutMs: 30_000, message: 'the link shows the trimmed video' });

    const r = /** @type {Record<string, any>} */ (await row(videoId));
    expect(Math.abs(Number(r['duration_ms']) - (recorded.durationMs - trimMs))).toBeLessThan(400);
    const media = await keys(`videos/${videoId}/media/`);
    expect(media).toEqual([r['media_key']]);
    for (const old of mediaBefore) expect(media).not.toContain(old);
    expect(sha(/** @type {Uint8Array} */ (await object(`videos/${videoId}/files/poster.webp`)))).not.toBe(posterBefore);

    const shots = pattern.steps.map((s) => s.screenshot).filter((s) => s !== null);
    const files = await keys(`videos/${videoId}/files/`);
    expect(files.sort()).toEqual(
      ['ai.md', 'captions.vtt', 'pattern.json', 'pattern.md', 'poster.webp', 'transcript.json', ...shots].map((n) => `videos/${videoId}/files/${n}`).sort(),
    );
    for (const name of ['pattern.json', 'pattern.md', 'ai.md', 'transcript.json', 'captions.vtt']) {
      const body = await text(`videos/${videoId}/files/${name}`);
      expect(body, name).not.toContain(CUT_WORDS);
      expect(body, name).not.toContain(CUT_CUE);
      for (const s of cutSteps) expect(body, name).not.toContain(String(s['id']));
    }
    const served = await Promise.all(shots.map(async (n) => sha(/** @type {Uint8Array} */ (await object(`videos/${videoId}/files/${n}`)))));
    for (const h of cutShots) expect(served).not.toContain(h);
    // Owner-only raw transcript parts (`transcript-raw/{n}.json`, original time) that overlap the
    // trimmed part are deleted too (DELETE /segments); none left holds the cut speech.
    await pollUntil(async () => {
      for (const k of await keys(`videos/${videoId}/transcript-raw/`)) if ((await text(k)).includes(CUT_CUE)) return false;
      return true;
    }, { timeoutMs: 30_000, message: 'no raw transcript part with the cut speech' });
    expect((await keys(`videos/${videoId}/`)).filter((k) => !k.includes('/media/') && !k.includes('/files/') && !k.includes('/transcript-raw/'))).toEqual([]);

    // --- delete a kept step: gone from the server at the next publish, and from this computer ---
    const victim = /** @type {Record<string, any>} */ (kept.find((s) => s['id'] === expectedIds[0]));
    const victimShot = await shotHash(victim);
    await review.getByRole('tab', { name: /Steps/ }).click();
    await review.getByRole('button', { name: `More actions for step ${steps.indexOf(victim) + 1}` }).click();
    await review.getByRole('menuitem', { name: 'Delete step' }).click();
    const after = await pollUntil(async () => {
      const t = await text(`videos/${videoId}/files/pattern.json`);
      return t && !t.includes(String(victim['id'])) ? /** @type {{ steps: { screenshot: string|null }[] }} */ (JSON.parse(t)) : null;
    }, { timeoutMs: 30_000, message: 'the Pattern without the deleted step' });
    const shotsAfter = after.steps.map((s) => s.screenshot).filter((s) => s !== null);
    expect((await keys(`videos/${videoId}/files/steps/`)).sort()).toEqual(shotsAfter.map((n) => `videos/${videoId}/files/${n}`).sort());
    const servedAfter = await Promise.all(shotsAfter.map(async (n) => sha(/** @type {Uint8Array} */ (await object(`videos/${videoId}/files/${n}`)))));
    if (victimShot) expect(servedAfter).not.toContain(victimShot);
    for (const name of ['pattern.json', 'pattern.md', 'ai.md']) {
      expect(await text(`videos/${videoId}/files/${name}`), name).not.toContain(String(victim['id']));
    }
    const local = () =>
      popup.evaluate(async ({ id, stepId, file }) => {
        const { openDb } = await import(chrome.runtime.getURL('src/store/db.js'));
        const db = await openDb();
        const stepRow = await new Promise((res) => {
          const q = db.transaction('steps').objectStore('steps').get(stepId);
          q.onsuccess = () => res(q.result ?? null);
        });
        const opfs = await import(chrome.runtime.getURL('src/store/opfs.js'));
        return { row: stepRow !== null, shot: file ? (await opfs.getFile(id, `steps/${file}`)) !== null : false };
      }, { id: videoId, stepId: victim['id'], file: victim['shotFile'] ?? null });
    expect(await local()).toEqual({ row: true, shot: Boolean(victim['shotFile']) }); // inside the undo time
    await pollUntil(async () => {
      const l = await local();
      return !l.row && !l.shot;
    }, { timeoutMs: 15_000, message: 'the deleted step removed from this computer after the undo time' });

    // --- the notice is said once per video: a later trim hides the link again, silently ---
    await review.reload();
    await review.waitForSelector('html[data-ready]');
    await review.getByRole('slider', { name: 'Start of video' }).focus();
    await review.keyboard.press('ArrowRight');
    await pollUntil(async () => (await row(videoId))?.['status'] === 'processing', { timeoutMs: 1500, message: 'the link hidden again at the next trim' });
    await delay(500);
    await expect(review.getByText(NOTICE)).toHaveCount(0);
  } finally {
    await pages.stop();
    await server.stop();
  }
});
