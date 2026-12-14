// @ts-check
/**
 * S-06 and S-07 on a real 6 s recording: trim the start and cut a middle second with the
 * keyboard, check the readout, undo/redo, the preview skipping, the saved edit list, then render
 * the edited file and check that the cut frames are gone, it plays, seeks and has sound, and that
 * "Save file" saves it.
 */

import { expect, test } from './fixtures.js';
import { REVIEW_BROWSER_ARGS, SECOND_COLORS, installFakeBackground, openReviewScene, readVideo } from './review-support.js';
import { pollUntil } from './util.js';

test.use({ extraBrowserArgs: REVIEW_BROWSER_ARGS, viewport: { width: 1440, height: 900 } });

test('trim the start, cut a middle second, undo, render, save (S-06, S-07)', async ({ context, extensionId, serviceWorker }) => {
  await installFakeBackground(serviceWorker);
  const { page, video, rec } = await openReviewScene(context, extensionId);
  const readout = page.locator('.rv-readout');
  await expect(readout).toHaveText('0:06');
  await expect(page.locator('.rv-save-status')).toHaveText('Changes are saved on this computer.');

  // Start handle: Shift+→ moves 1 s (AC6).
  const start = page.getByRole('slider', { name: 'Start of video' });
  await start.focus();
  await page.keyboard.press('Shift+ArrowRight');
  await expect(start).toHaveAttribute('aria-valuetext', '0:01');
  await page.keyboard.press('ArrowRight');
  await expect(start).toHaveAttribute('aria-valuetext', '0:01');
  await expect(start).toHaveAttribute('aria-valuenow', '1.1');
  await page.keyboard.press('ArrowLeft');
  await expect(readout).toHaveText('0:06 → 0:05');
  await expect(readout).toHaveAttribute('aria-label', 'Length 6 seconds, now 5 seconds');

  // Playhead to 3.0 s, "Cut a part", then the selection to 3.0-4.0 s with the keyboard.
  const playhead = page.getByRole('slider', { name: 'Playhead' });
  await playhead.focus();
  await page.keyboard.press('Home');
  await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press('Shift+ArrowRight');
  await expect.poll(() => page.evaluate(() => /** @type {HTMLVideoElement} */ (document.querySelector('video')).currentTime)).toBeCloseTo(3, 1);
  await page.getByRole('button', { name: 'Cut a part' }).click();
  const cutStart = page.getByRole('slider', { name: 'Cut starts' });
  const cutEnd = page.getByRole('slider', { name: 'Cut ends' });
  await expect(cutStart).toHaveAttribute('aria-valuetext', '0:01');
  await expect(cutStart).toBeFocused();
  await page.keyboard.press('Shift+ArrowRight');
  for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowRight');
  await cutEnd.focus();
  for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowLeft');
  await expect(cutStart).toHaveAttribute('aria-valuenow', '3');
  await expect(cutEnd).toHaveAttribute('aria-valuenow', '4');
  await expect(page.locator('.rv-cutbar-label')).toHaveText('Cut 0:01');
  await page.getByRole('button', { name: 'Cut', exact: true }).click();
  await expect(readout).toHaveText('0:06 → 0:04');
  await expect(page.getByRole('button', { name: 'Bring back this part' })).toHaveCount(1);

  // Undo and redo (AC3, with this video's numbers).
  await page.keyboard.press('Control+z');
  await expect(readout).toHaveText('0:06 → 0:05');
  await page.keyboard.press('Control+Shift+z');
  await expect(readout).toHaveText('0:06 → 0:04');

  // Saved 2 s after the last change, with a new version, then the offscreen document is kicked.
  const saved = await pollUntil(async () => {
    const v = await readVideo(page, video.id);
    return v && v['editsVersion'] >= 1 ? v : null;
  }, { timeoutMs: 8000, message: 'edits were not saved' });
  expect(saved['edits']).toEqual({ trimStartMs: 1000, trimEndMs: null, cuts: [{ startMs: 3000, endMs: 4000 }] });
  await expect.poll(async () => (await serviceWorker.evaluate(() => /** @type {any} */ (globalThis).reviewMessages)).some((/** @type {any} */ m) => m.type === 'sw/kick' && m.videoId === video.id)).toBe(true);

  // Preview: playing across the cut never shows 3.05-3.95 s of the original.
  const seen = await page.evaluate(async () => {
    const v = /** @type {HTMLVideoElement} */ (document.querySelector('video'));
    v.muted = true;
    v.currentTime = 2.4;
    await new Promise((r) => (v.onseeked = r));
    /** @type {number[]} */
    const times = [];
    await v.play();
    const end = performance.now() + 1500;
    while (performance.now() < end) {
      times.push(v.currentTime);
      await new Promise((r) => requestAnimationFrame(r));
    }
    v.pause();
    return times;
  });
  expect(seen.some((t) => t > 3.05 && t < 3.95)).toBe(false);
  expect(Math.max(...seen)).toBeGreaterThan(4);

  // Render the edit (what the offscreen render job does with src/review/materialize.js), then
  // check the file itself.
  const result = await page.evaluate(async ({ id, ext, colors }) => {
    const { renderEdited } = await import(chrome.runtime.getURL('src/review/materialize.js'));
    const { keptRanges } = await import(chrome.runtime.getURL('src/lib/edits.js'));
    const opfs = await import(chrome.runtime.getURL('src/store/opfs.js'));
    const { openDb } = await import(chrome.runtime.getURL('src/store/db.js'));
    const db = await openDb();
    /** @type {any} */
    const rec = await new Promise((r) => { const q = db.transaction('videos').objectStore('videos').get(id); q.onsuccess = () => r(q.result); });
    const original = await opfs.getFile(id, `original.${ext}`);
    const t0 = performance.now();
    const out = await renderEdited(original, keptRanges(rec.edits, rec.durationMs));
    const ms = performance.now() - t0;
    await opfs.writeFile(id, `final.${ext}`, out.blob);
    await new Promise((r) => { const tx = db.transaction('videos', 'readwrite'); tx.objectStore('videos').put({ ...rec, finalEditsVersion: rec.editsVersion }); tx.oncomplete = r; });
    const el = document.createElement('video');
    el.src = URL.createObjectURL(out.blob);
    el.muted = true;
    await new Promise((r, j) => { el.onloadeddata = r; el.onerror = () => j(new Error('cannot load')); });
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 36;
    const ctx = /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d', { willReadFrequently: true }));
    /** @param {number} t */
    const colorAt = async (t) => {
      el.currentTime = t;
      await new Promise((r) => (el.onseeked = r));
      ctx.drawImage(el, 0, 0, 64, 36);
      const [r, g, b] = ctx.getImageData(32, 6, 1, 1).data;
      let best = -1;
      let bestD = Infinity;
      colors.forEach((c, i) => {
        const d = Math.abs(c[0] - r) + Math.abs(c[1] - g) + Math.abs(c[2] - b);
        if (d < bestD) { bestD = d; best = i; }
      });
      return best;
    };
    /** @type {number[]} */
    const frames = [];
    for (let t = 0.05; t < el.duration; t += 0.1) frames.push(await colorAt(t));
    const atJoin = { before: await colorAt(1.95), after: await colorAt(2.05) };
    el.muted = false;
    el.currentTime = 0;
    await el.play();
    await new Promise((r) => setTimeout(r, 700));
    el.pause();
    return { duration: el.duration, frames, atJoin, audio: /** @type {any} */ (el).webkitAudioDecodedByteCount, ms, size: out.blob.size };
  }, { id: video.id, ext: rec.ext, colors: SECOND_COLORS });
  console.log(`render of the 6 s test video: ${Math.round(result.ms)} ms`);
  expect(Math.abs(result.duration - 4)).toBeLessThan(0.1);
  expect(result.frames).not.toContain(0);
  expect(result.frames).not.toContain(3);
  expect(result.atJoin).toEqual({ before: 2, after: 4 });
  expect(result.audio).toBeGreaterThan(0);

  // Save file → Video: the rendered file lands in Downloads/Shuttle.
  await page.reload();
  await page.waitForSelector('html[data-ready]');
  // Playwright takes over downloads (it stores them under a random name), so the requested
  // path is read from the chrome.downloads.download call itself.
  await page.evaluate(() => {
    const original = chrome.downloads.download.bind(chrome.downloads);
    /** @type {any} */ (window).requested = [];
    /** @type {any} */ (chrome.downloads).download = (/** @type {any} */ o) => {
      /** @type {any} */ (window).requested.push(o.filename);
      return original(o);
    };
  });
  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Save file' }).click();
  await page.getByRole('menuitem', { name: `Video (.${rec.ext})` }).click();
  const download = await downloading;
  await expect(page.getByRole('status').filter({ hasText: 'Saved to Downloads/Shuttle' })).toBeVisible();
  expect(await page.evaluate(() => /** @type {any} */ (window).requested)).toEqual([`Shuttle/Create an R2 bucket.${rec.ext}`]);
  const { size } = await import('node:fs').then((fs) => download.path().then((p) => fs.statSync(p)));
  expect(size).toBe(result.size);
});

test('I, O and X cut the same part as the pointer (S-06 AC7)', async ({ context, extensionId, serviceWorker }) => {
  await installFakeBackground(serviceWorker);
  const { page, video } = await openReviewScene(context, extensionId);
  const playhead = page.getByRole('slider', { name: 'Playhead' });
  await playhead.focus();
  await page.keyboard.press('Home');
  for (let i = 0; i < 3; i++) await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press('i');
  await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press('o');
  await page.keyboard.press('x');
  await expect(page.locator('.rv-readout')).toHaveText('0:06 → 0:05');
  const saved = await pollUntil(async () => {
    const v = await readVideo(page, video.id);
    return v && v['editsVersion'] >= 1 ? v : null;
  }, { timeoutMs: 8000, message: 'edits were not saved' });
  expect(saved['edits'].cuts).toEqual([{ startMs: 3000, endMs: 4000 }]);

  // "Bring back this part" and "Undo all changes".
  await page.getByRole('button', { name: 'Bring back this part' }).click();
  await expect(page.locator('.rv-readout')).toHaveText('0:06');
  await page.keyboard.press('Control+z');
  await expect(page.locator('.rv-readout')).toHaveText('0:06 → 0:05');
  await page.getByRole('button', { name: 'More trim options' }).click();
  await page.getByRole('menuitem', { name: 'Undo all changes' }).click();
  await expect(page.locator('.rv-readout')).toHaveText('0:06');
});
