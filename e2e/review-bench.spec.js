// @ts-check
/**
 * How long rendering an edit takes for a long video. Runs only with SHUTTLE_BENCH=1.
 * Makes a 720p30 (SHUTTLE_BENCH_1080=1: 1080p30) H.264/AAC file of SHUTTLE_BENCH_SECONDS (default 300) with key frames 10 s apart
 * (like MediaRecorder), then renders it with both ends trimmed and two cuts, and checks the length.
 */

import { expect, test } from './fixtures.js';
import { REVIEW_BROWSER_ARGS, prepareBuild } from './review-support.js';

test.skip(!process.env['SHUTTLE_BENCH'], 'set SHUTTLE_BENCH=1 to run the render benchmark');
test.use({ extraBrowserArgs: REVIEW_BROWSER_ARGS });

test('render time for a long video', async ({ context, extensionId }) => {
  test.setTimeout(20 * 60_000);
  await prepareBuild();
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/src/library/library.html`);
  const seconds = Number(process.env['SHUTTLE_BENCH_SECONDS'] ?? 300);
  const tall = process.env['SHUTTLE_BENCH_1080'] ? 1080 : 720;
  const result = await page.evaluate(async ({ total, height }) => {
    const width = Math.round((height * 16) / 9);
    const mb = await import(chrome.runtime.getURL('vendor/mediabunny.js'));
    const { renderEdited } = await import(chrome.runtime.getURL('src/review/materialize.js'));
    const t0 = performance.now();
    const canvas = new OffscreenCanvas(width, height);
    const g = /** @type {OffscreenCanvasRenderingContext2D} */ (canvas.getContext('2d'));
    const target = new mb.BufferTarget();
    const output = new mb.Output({ format: new mb.Mp4OutputFormat({ fastStart: 'in-memory' }), target });
    const video = new mb.CanvasSource(canvas, { codec: 'avc', bitrate: height > 720 ? 5_000_000 : 2_500_000, keyFrameInterval: 10 });
    const audioCodec = await mb.getFirstEncodableAudioCodec(['aac', 'opus']);
    const audio = new mb.AudioSampleSource({ codec: audioCodec ?? 'opus', bitrate: 128_000 });
    output.addVideoTrack(video, { frameRate: 30 });
    output.addAudioTrack(audio);
    await output.start();
    const rate = 48_000;
    for (let s = 0; s < total; s++) {
      const data = new Float32Array(rate * 2);
      for (let i = 0; i < rate; i++) data[i] = data[i + rate] = 0.2 * Math.sin((2 * Math.PI * 440 * (s * rate + i)) / rate);
      await audio.add(new mb.AudioSample({ data, format: 'f32-planar', numberOfChannels: 2, sampleRate: rate, timestamp: s }));
      for (let f = 0; f < 30; f++) {
        const t = s + f / 30;
        g.fillStyle = `hsl(${(t * 12) % 360} 60% 92%)`;
        g.fillRect(0, 0, width, height);
        g.fillStyle = '#1f2937';
        g.fillRect(0, 0, width, 56);
        g.font = 'bold 48px sans-serif';
        g.fillStyle = '#111827';
        g.fillText(`Second ${s}, frame ${f}`, 80, 200);
        g.fillRect(80 + ((t * 40) % 1000), 400, 120, 120);
        await video.add(t, 1 / 30);
      }
    }
    await output.finalize();
    const made = performance.now() - t0;
    const file = new Blob([/** @type {ArrayBuffer} */ (target.buffer)], { type: 'video/mp4' });
    const T = total * 1000;
    const at = (/** @type {number} */ f) => Math.round(T * f);
    // Both ends trimmed by 5 s, cuts at 20-25% and 50-53% of the video.
    const kept = [
      { startMs: 5000, endMs: at(0.2) },
      { startMs: at(0.25), endMs: at(0.5) },
      { startMs: at(0.53), endMs: T - 5000 },
    ];
    const t1 = performance.now();
    const out = await renderEdited(file, kept);
    const renderMs = performance.now() - t1;
    const el = document.createElement('video');
    el.src = URL.createObjectURL(out.blob);
    await new Promise((r) => (el.onloadedmetadata = r));
    return { madeMs: made, renderMs, inBytes: file.size, outBytes: out.blob.size, duration: el.duration, expected: out.durationMs / 1000, audioCodec };
  }, { total: seconds, height: tall });
  console.log(`bench ${seconds} s ${tall}p30: ${JSON.stringify(result)}`);
  expect(Math.abs(result.duration - result.expected)).toBeLessThan(0.15);
});
