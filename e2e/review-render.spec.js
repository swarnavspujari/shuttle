// @ts-check
/**
 * The edited video is really cut: render a seeded 6 s recording with the start trimmed and a
 * middle second cut, then check the file (duration, playback, seeking, sound, and that no frame
 * of the removed parts is left). Runs for every container MediaRecorder offers in this Chromium.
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
    const video = await recordTestVideo(page, { mimeType: /** @type {string} */ (type), seconds: 6 });
    const result = await page.evaluate(async ({ base64, mimeType, colors }) => {
      const mod = await import(chrome.runtime.getURL('src/review/materialize.js'));
      const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
      const original = new Blob([bytes], { type: mimeType });
      const t0 = performance.now();
      const out = await mod.renderEdited(original, [
        { startMs: 1000, endMs: 3000 },
        { startMs: 4000, endMs: 6000 },
      ]);
      const ms = performance.now() - t0;
      const el = document.createElement('video');
      el.muted = true;
      el.src = URL.createObjectURL(out.blob);
      document.body.append(el);
      await new Promise((r, j) => { el.onloadeddata = r; el.onerror = () => j(new Error('cannot load')); });
      const canvas = document.createElement('canvas');
      canvas.width = 64; canvas.height = 36;
      const ctx = /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d', { willReadFrequently: true }));
      /** @param {number} t */
      const colorAt = async (t) => {
        el.currentTime = t;
        await new Promise((r) => (el.onseeked = r));
        ctx.drawImage(el, 0, 0, 64, 36);
        const [r, g, b] = ctx.getImageData(32, 6, 1, 1).data;
        let best = -1; let bestD = Infinity;
        colors.forEach((c, i) => { const d = Math.abs(c[0] - r) + Math.abs(c[1] - g) + Math.abs(c[2] - b); if (d < bestD) { bestD = d; best = i; } });
        return best;
      };
      /** @type {number[]} */
      const seen = [];
      for (let t = 0.05; t < el.duration; t += 0.1) seen.push(await colorAt(t));
      const at = { a: await colorAt(0.5), b: await colorAt(1.9), c: await colorAt(2.1), d: await colorAt(3.5) };
      el.muted = false;
      el.currentTime = 0;
      await el.play();
      await new Promise((r) => setTimeout(r, 800));
      el.pause();
      const audioBytes = /** @type {any} */ (el).webkitAudioDecodedByteCount;
      return { duration: el.duration, seen, at, audioBytes, ms, mimeType: out.mimeType, size: out.blob.size, durationMs: out.durationMs };
    }, { base64: video.base64, mimeType: video.mimeType, colors: SECOND_COLORS });
    console.log(name, JSON.stringify(result));
    expect(Math.abs(result.duration - 4)).toBeLessThan(0.1);
    expect(result.at).toEqual({ a: 1, b: 2, c: 4, d: 5 });
    expect(result.seen).not.toContain(0);
    expect(result.seen).not.toContain(3);
    expect(result.audioBytes).toBeGreaterThan(0);
  });
}
