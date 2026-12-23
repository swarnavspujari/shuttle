// @ts-check
/**
 * The edited video is really cut: render a seeded 6 s recording with the start trimmed and a
 * middle second cut, then check the file (duration, playback, seeking, sound, and that no frame
 * of the removed parts is left). Runs for every container MediaRecorder offers in this Chromium.
 *
 * Where the cuts go: the test video draws its colours by the clock of the page, but the file's
 * own timeline starts at the first frame the encoder hands over, which on a busy machine is up to
 * about half a second after that clock started (seen with MP4, whose video then runs ahead of
 * its timeline), and a stalled frame loop stretches a colour. So a colour does not start at a whole
 * second of the file. The test looks up where colours 1, 3, 4 and 6 start in the file it recorded
 * and cuts there (keep colours 1-2 and 4-5, drop 0 and 3); the checks on the result (what is left,
 * what is gone, and where) stay as they were.
 */

import { expect, test } from './fixtures.js';
import { REVIEW_BROWSER_ARGS, SECOND_COLORS, prepareBuild, recordTestVideo, supportedRecorderType } from './review-support.js';

test.use({ extraBrowserArgs: REVIEW_BROWSER_ARGS });
test.beforeAll(async () => {
  await prepareBuild();
});

const TYPES = [
  { name: 'mp4', types: ['video/mp4;codecs=avc1.640028,mp4a.40.2', 'video/mp4;codecs=avc1,mp4a.40.2'] },
  { name: 'webm', types: ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus'] },
];

for (const { name, types } of TYPES) {
  test(`renderEdited cuts exactly (${name})`, async ({ context, extensionId }) => {
    const page = await context.newPage();
    await page.goto(`chrome-extension://${extensionId}/src/review/review.html?id=probe`);
    const type = await supportedRecorderType(page, types);
    test.skip(type === null, `MediaRecorder cannot record ${name} here`);
    const video = await recordTestVideo(page, { mimeType: /** @type {string} */ (type), seconds: 6, steady: true });
    const result = await page.evaluate(async ({ base64, mimeType, colors, recordedMs }) => {
      const mod = await import(chrome.runtime.getURL('src/review/materialize.js'));
      const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
      const original = new Blob([bytes], { type: mimeType });
      /** @param {Blob} blob @returns {Promise<HTMLVideoElement>} */
      const load = async (blob) => {
        const v = document.createElement('video');
        v.muted = true;
        v.src = URL.createObjectURL(blob);
        document.body.append(v);
        await new Promise((r, j) => { v.onloadeddata = r; v.onerror = () => j(new Error('cannot load')); });
        return v;
      };
      const canvas = document.createElement('canvas');
      canvas.width = 64; canvas.height = 36;
      const ctx = /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d', { willReadFrequently: true }));
      /** @param {HTMLVideoElement} v @param {number} t The colour (index) shown at second `t` of `v`. */
      const colorOf = async (v, t) => {
        v.currentTime = t;
        await new Promise((r) => (v.onseeked = r));
        ctx.drawImage(v, 0, 0, 64, 36);
        const [r, g, b] = ctx.getImageData(32, 6, 1, 1).data;
        let best = -1; let bestD = Infinity;
        colors.forEach((c, i) => { const d = Math.abs(c[0] - r) + Math.abs(c[1] - g) + Math.abs(c[2] - b); if (d < bestD) { bestD = d; best = i; } });
        return best;
      };
      // Where colour `k` starts in the original, to 5 ms: `before` still shows an earlier colour (a
      // seek shows the frame that covers the moment), `at` already shows colour `k`.
      const source = await load(original);
      // A WebM from MediaRecorder has no duration in its header (Infinity until it is played to the end).
      const sourceMs = Number.isFinite(source.duration) ? source.duration * 1000 : recordedMs;
      /** @param {number} k */
      const startOf = async (k) => {
        let lo = 0; let hi = sourceMs / 1000;
        while (hi - lo > 0.005) {
          const mid = (lo + hi) / 2;
          if ((await colorOf(source, mid)) >= k) hi = mid; else lo = mid;
        }
        return { before: lo * 1000, at: hi * 1000 };
      };
      // A range ends at `before` (no frame of the next colour). It starts a frame (50 ms) after `at`:
      // renderEdited keeps a frame that only overlaps the range by a few ms, because a MediaRecorder
      // frame lasts longer than the gap to the next one when frames arrive unevenly, and that last
      // frame of the colour before would show for a moment at the start (by design, see placeFrame).
      const start1 = Math.ceil((await startOf(1)).at) + 50;
      const end1 = Math.floor((await startOf(3)).before);
      const start2 = Math.ceil((await startOf(4)).at) + 50;
      const end2 = Math.min(Math.floor((await startOf(6)).before), sourceMs);
      const t0 = performance.now();
      const out = await mod.renderEdited(original, [
        { startMs: start1, endMs: end1 },
        { startMs: start2, endMs: end2 },
      ]);
      const ms = performance.now() - t0;
      const len1 = (end1 - start1) / 1000;
      const expectedDuration = len1 + (end2 - start2) / 1000;
      const el = await load(out.blob);
      /** @param {number} t */
      const colorAt = (t) => colorOf(el, t);
      /** @type {number[]} */
      const seen = [];
      for (let t = 0.05; t < el.duration; t += 0.1) seen.push(await colorAt(t));
      // Just inside each end of both ranges, and either side of the seam between them.
      const at = {
        a: await colorAt(0.1),
        b: await colorAt(len1 - 0.1),
        c: await colorAt(len1 + 0.1),
        d: await colorAt(expectedDuration - 0.15),
      };
      el.muted = false;
      el.currentTime = 0;
      await el.play();
      await new Promise((r) => setTimeout(r, 800));
      el.pause();
      const audioBytes = /** @type {any} */ (el).webkitAudioDecodedByteCount;
      return { duration: el.duration, expectedDuration, cuts: [start1, end1, start2, end2], seen, at, audioBytes, ms, mimeType: out.mimeType, size: out.blob.size, durationMs: out.durationMs };
    }, { base64: video.base64, mimeType: video.mimeType, colors: SECOND_COLORS, recordedMs: video.durationMs });
    console.log(name, JSON.stringify(result));
    expect(Math.abs(result.duration - result.expectedDuration)).toBeLessThan(0.1);
    expect(result.expectedDuration).toBeGreaterThan(2.5); // the ranges are not empty
    expect(result.at).toEqual({ a: 1, b: 2, c: 4, d: 5 });
    expect(result.seen).not.toContain(0);
    expect(result.seen).not.toContain(3);
    expect(result.audioBytes).toBeGreaterThan(0);
  });
}
