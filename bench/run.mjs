// @ts-check
/**
 * One-command Shuttle recording & step-picture benchmark harness.
 *
 * Drives the real Chrome MV3 extension in headless Chromium against the deterministic 60 s
 * 1920x1080 SOP fixture (`bench/sop-fixture.html`), waits for the tidy remux pass, decodes
 * candidate and 8 Mbps 1 s-keyframe reference videos with vendored `mediabunny` (WebCodecs),
 * computes luma SSIM (mean and 5th percentile across 66 matched timestamps), saves 3 small-text
 * PNG crops per run into `bench/out/crops/`, measures Chrome CPU via CDP `SystemInfo`, and
 * benchmarks step-picture WebP/AVIF encoding vs PNG.
 *
 * Updates `bench/REPORT.md` and `bench/out/results.json` after EVERY completed run so a timeout
 * preserves all finished measurements.
 *
 * Usage (one command):
 *   node bench/run.mjs
 *
 * Optional flags:
 *   --configs=v0-baseline,v5-fps20   Run a subset of video configs
 *   --video-only                     Skip step-picture benchmark
 *   --pictures-only                  Skip video benchmark
 *   --report-only                    Re-render the REPORT.md tables from bench/out/results.json
 *   --force-ref                      Re-record bench/out/ref-8m-high.mp4 even if cached
 *   --reps=2                         Record each config/quality this many times (results are averaged)
 *   --duration=60                    Override fixture duration in seconds (default 60)
 */

import { chromium } from '@playwright/test';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildExtension } from '../e2e/build-extension.mjs';
import { ask, openSender, tabIdOf, tabOptions, videoRecord, waitForRec } from '../e2e/recorder-driver.js';
import { delay, pollUntil } from '../e2e/util.js';
import { CROP_SPECS, SAMPLE_TIMESTAMPS, SYNC_PROBE } from './ssim.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.join(HERE, 'out');
const CROPS_DIR = path.join(OUT_DIR, 'crops');
const REPORT_PATH = path.join(HERE, 'REPORT.md');
const RESULTS_PATH = path.join(OUT_DIR, 'results.json');
const REF_FILE = 'ref-8m-high.mp4';
const SERVICE_WORKER_SUFFIX = '/src/sw/service-worker.js';

/** Pass/fail targets (see REPORT.md section 2). */
const TARGETS = Object.freeze({
  videoReductionPct: 25,
  videoMeanSsimDropMax: 0.003,
  videoP5SsimDropMax: 0.01,
  pictureReductionPct: 20,
  pictureSsimDropMax: 0.005,
});

/**
 * Reference recording config (8 Mbps, 1 s keyframes, 30 fps, default hint/mode).
 */
const REF_CONFIG = Object.freeze({
  id: 'ref-8m',
  label: 'Reference (8 Mbps, 1 s KF, 30 fps)',
  fps: 30,
  contentHint: '',
  bitrateMode: '',
  keyFrameMs: 1000,
  highBps: 8_000_000,
  standardBps: 8_000_000,
  qualities: ['high'],
});

/**
 * 8 measured video configurations (at most 8 per brief budget).
 */
const VIDEO_CONFIGS = Object.freeze([
  { id: 'v0-baseline', label: 'Baseline (30 fps, hint=none, mode=default)', fps: 30, contentHint: '', bitrateMode: '', qualities: ['high', 'standard'] },
  { id: 'v1-hint-detail', label: 'contentHint=detail (30 fps)', fps: 30, contentHint: 'detail', bitrateMode: '', qualities: ['high'] },
  { id: 'v2-hint-text', label: 'contentHint=text (30 fps)', fps: 30, contentHint: 'text', bitrateMode: '', qualities: ['high'] },
  { id: 'v3-vbr', label: 'videoBitrateMode=variable (30 fps)', fps: 30, contentHint: '', bitrateMode: 'variable', qualities: ['high'] },
  { id: 'v4-fps20', label: 'maxFrameRate=20 only', fps: 20, contentHint: '', bitrateMode: '', qualities: ['high'] },
  { id: 'v5-all', label: 'detail + variable + 20 fps', fps: 20, contentHint: 'detail', bitrateMode: 'variable', qualities: ['high', 'standard'] },
  { id: 'v6-fps15', label: 'maxFrameRate=15 only', fps: 15, contentHint: '', bitrateMode: '', qualities: ['high'] },
  { id: 'v7-bps600k', label: 'high bitrate cap 600 kbps (30 fps)', fps: 30, contentHint: '', bitrateMode: '', highBps: 600_000, qualities: ['high'] },
].map((c) => Object.freeze({ keyFrameMs: 10_000, ...c })));

/** 4 representative SOP step-picture scenes (1920x1080 CSS px). */
const STEP_SHOTS = Object.freeze([
  Object.freeze({
    id: 'shot1-table',
    label: 'Page 1 dense 12 px table',
    privateRects: [{ x: 560, y: 292, width: 220, height: 28 }],
    ring: { x: 1648, y: 72, width: 224, height: 34 },
  }),
  Object.freeze({
    id: 'shot2-form',
    label: 'Page 2 filled onboarding form',
    privateRects: [{ x: 268, y: 312, width: 810, height: 36 }],
    ring: { x: 1648, y: 72, width: 224, height: 34 },
  }),
  Object.freeze({
    id: 'shot3-modal',
    label: 'Page 2 provisioning modal overlay',
    privateRects: [],
    ring: { x: 640, y: 360, width: 640, height: 320 },
  }),
  Object.freeze({
    id: 'shot4-runbook',
    label: 'Page 3 runbook + monospace JSON',
    privateRects: [],
    ring: { x: 1660, y: 78, width: 210, height: 34 },
  }),
]);

/** @returns {Record<string, string|boolean>} */
function parseArgs(argv) {
  /** @type {Record<string, string|boolean>} */
  const out = {};
  for (const arg of argv) {
    if (!arg.startsWith('--')) continue;
    const eq = arg.indexOf('=');
    if (eq === -1) out[arg.slice(2)] = true;
    else out[arg.slice(2, eq)] = arg.slice(eq + 1);
  }
  return out;
}

/** Resolves the pinned Chromium executable path (defaulting to ms-playwright chromium-1254 on Windows). */
function resolveChromiumExecutable() {
  const fromEnv = process.env['SHUTTLE_CHROMIUM_PATH'];
  if (fromEnv) return fromEnv;
  if (process.platform === 'win32' && process.env['LOCALAPPDATA']) {
    const pinned = path.join(
      process.env['LOCALAPPDATA'],
      'ms-playwright',
      'chromium-1254',
      'chrome-win64',
      'chrome.exe',
    );
    if (existsSync(pinned)) return pinned;
  }
  return undefined;
}

/**
 * Starts the local loopback server for `bench/sop-fixture.html`, `bench/out/`, and fast binary
 * uploads from extension OPFS to `bench/out/`.
 */
async function startBenchServer() {
  await fs.mkdir(CROPS_DIR, { recursive: true });
  const fixtureHtml = await fs.readFile(path.join(HERE, 'sop-fixture.html'), 'utf8');

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const method = req.method ?? 'GET';
    const cors = {
      'access-control-allow-origin': '*',
      'access-control-allow-methods': 'GET, POST, OPTIONS',
      'access-control-allow-headers': 'content-type',
    };

    if (method === 'OPTIONS') {
      res.writeHead(204, cors);
      res.end();
      return;
    }

    if (method === 'GET' && url.pathname === '/sop-fixture.html') {
      res.writeHead(200, { ...cors, 'content-type': 'text/html; charset=utf-8' });
      res.end(fixtureHtml);
      return;
    }

    if (method === 'POST' && url.pathname === '/bench-upload') {
      const rel = url.searchParams.get('name') ?? '';
      if (!/^[a-zA-Z0-9._/-]+$/.test(rel) || rel.includes('..') || rel.startsWith('/')) {
        res.writeHead(400, { ...cors, 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'bad name' }));
        return;
      }
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const buf = Buffer.concat(chunks);
      const dest = path.join(OUT_DIR, rel);
      await fs.mkdir(path.dirname(dest), { recursive: true });
      await fs.writeFile(dest, buf);
      res.writeHead(200, { ...cors, 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, bytes: buf.length }));
      return;
    }

    if (method === 'GET' && url.pathname.startsWith('/bench-out/')) {
      const rel = decodeURIComponent(url.pathname.slice('/bench-out/'.length));
      if (!/^[a-zA-Z0-9._/-]+$/.test(rel) || rel.includes('..') || rel.startsWith('/')) {
        res.writeHead(400, cors);
        res.end();
        return;
      }
      const filePath = path.join(OUT_DIR, rel);
      try {
        const data = await fs.readFile(filePath);
        const ct = rel.endsWith('.mp4')
          ? 'video/mp4'
          : rel.endsWith('.webm')
            ? 'video/webm'
            : rel.endsWith('.png')
              ? 'image/png'
              : 'application/octet-stream';
        res.writeHead(200, { ...cors, 'content-type': ct, 'content-length': String(data.length) });
        res.end(data);
      } catch {
        res.writeHead(404, cors);
        res.end();
      }
      return;
    }

    res.writeHead(404, cors);
    res.end();
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  const addr = /** @type {import('node:net').AddressInfo} */ (server.address());
  return {
    origin: `http://127.0.0.1:${addr.port}`,
    stop: () => new Promise((resolve) => server.close(() => resolve(undefined))),
  };
}

/**
 * Replaces a single regex match in `text` and throws if not matched (prevents silent bench bugs).
 * @param {string} text
 * @param {RegExp} pattern
 * @param {string} replacement
 * @param {string} what
 * @returns {string}
 */
function mustReplace(text, pattern, replacement, what) {
  if (!pattern.test(text)) throw new Error(`bench patch failed: could not find ${what}`);
  return text.replace(pattern, replacement);
}

/**
 * Builds an isolated temporary extension copy for `cfg` and copies `bench/ssim.js` into its popup
 * folder so browser-side evaluation can import it under extension `script-src 'self'` CSP.
 * Never touches repository `src/`.
 * @param {typeof VIDEO_CONFIGS[number] | typeof REF_CONFIG} cfg
 */
async function buildBenchExtension(cfg) {
  const { dir, extensionId } = await buildExtension();
  // Make bench/ssim.js importable from the popup page under extension CSP.
  await fs.copyFile(path.join(HERE, 'ssim.js'), path.join(dir, 'src', 'popup', 'bench-ssim.js'));

  // The levers are patched into the temporary copy only; repository `src/` is never touched.
  const constantsFile = path.join(dir, 'src', 'shared', 'constants.js');
  let constantsSrc = await fs.readFile(constantsFile, 'utf8');
  for (const [key, value, pattern] of [
    ['highBps', 'cfg.highBps', /(high:\s*Object\.freeze\(\{\s*width:\s*1920,\s*height:\s*1080,\s*bps:\s*)[\d_]+(\s*\}\))/],
    ['standardBps', 'cfg.standardBps', /(standard:\s*Object\.freeze\(\{\s*width:\s*1280,\s*height:\s*720,\s*bps:\s*)[\d_]+(\s*\}\))/],
  ]) {
    if (key in cfg && typeof cfg[key] === 'number') {
      constantsSrc = mustReplace(constantsSrc, pattern, `$1${cfg[key]}$2`, `QUALITY ${key}`);
    }
  }
  await fs.writeFile(constantsFile, constantsSrc);

  const mediaFile = path.join(dir, 'src', 'offscreen', 'media.js');
  let mediaSrc = await fs.readFile(mediaFile, 'utf8');
  mediaSrc = mustReplace(mediaSrc, /const KEY_FRAME_MS = [\d_]+;/, `const KEY_FRAME_MS = ${cfg.keyFrameMs};`, 'KEY_FRAME_MS');
  mediaSrc = mustReplace(mediaSrc, /maxHeight: max\.height, maxFrameRate: 30 \}/, `maxHeight: max.height, maxFrameRate: ${cfg.fps} }`, 'tab/screen maxFrameRate');
  if (cfg.contentHint) {
    // Both the source track and the track the recorder reads (the compositor's generator).
    mediaSrc = mustReplace(
      mediaSrc,
      /const videoTrack = compositor\.track;/,
      `const videoTrack = compositor.track;\n    if (options.source !== 'camera') { sourceTrack.contentHint = '${cfg.contentHint}'; videoTrack.contentHint = '${cfg.contentHint}'; }`,
      'contentHint hook',
    );
  }
  if (cfg.bitrateMode) {
    mediaSrc = mustReplace(
      mediaSrc,
      /return new MediaRecorder\(new MediaStream\(tracks\), options\);/,
      `/** @type {any} */ (options).videoBitrateMode = '${cfg.bitrateMode}';\n  return new MediaRecorder(new MediaStream(tracks), options);`,
      'videoBitrateMode hook',
    );
  }
  await fs.writeFile(mediaFile, mediaSrc);

  return { dir, extensionId };
}

/**
 * Launches headless Chromium with the built extension copy loaded (mirrors `e2e/fixtures.js`).
 * @param {string} extensionDir
 * @param {string} extensionId
 * @param {string|undefined} executablePath
 */
async function launchBenchContext(extensionDir, extensionId, executablePath) {
  const profileDir = await fs.mkdtemp(path.join(os.tmpdir(), 'shuttle-bench-'));
  const context = await chromium.launchPersistentContext(profileDir, {
    ...(executablePath ? { executablePath } : { channel: 'chromium' }),
    headless: true,
    ignoreDefaultArgs: ['--mute-audio'],
    args: [
      `--disable-extensions-except=${extensionDir}`,
      `--load-extension=${extensionDir}`,
      `--allowlisted-extension-id=${extensionId}`,
      '--window-size=1920,1180',
    ],
  });
  const isOurs = (/** @type {import('@playwright/test').Worker} */ w) =>
    w.url().startsWith('chrome-extension://') && w.url().endsWith(SERVICE_WORKER_SUFFIX);
  const serviceWorker =
    context.serviceWorkers().find(isOurs) ??
    (await context.waitForEvent('serviceworker', { predicate: isOurs, timeout: 15_000 }));
  return { context, serviceWorker, profileDir };
}

/**
 * Snapshots Chrome process CPU seconds via CDP `SystemInfo.getProcessInfo` (browser-level) and
 * page renderer `Performance.getMetrics` (`TaskDuration`). Returns null fields cleanly if
 * unsupported so CPU measurement never aborts a run.
 * @param {import('@playwright/test').BrowserContext} context
 * @param {import('@playwright/test').Page} page
 */
async function createCpuMeter(context, page) {
  /** @type {import('@playwright/test').CDPSession|null} */
  let browserCdp = null;
  /** @type {import('@playwright/test').CDPSession|null} */
  let pageCdp = null;
  try {
    const browser = context.browser();
    if (browser) browserCdp = await browser.newBrowserCDPSession();
  } catch {
    browserCdp = null;
  }
  try {
    pageCdp = await context.newCDPSession(page);
    await pageCdp.send('Performance.enable');
  } catch {
    pageCdp = null;
  }

  const read = async () => {
    /** @type {{ totalSec: number, byType: Record<string, number> }|null} */
    let sys = null;
    if (browserCdp) {
      try {
        const res = await browserCdp.send('SystemInfo.getProcessInfo');
        let totalSec = 0;
        /** @type {Record<string, number>} */
        const byType = {};
        for (const p of res.processInfo ?? []) {
          const t = typeof p.cpuTime === 'number' && Number.isFinite(p.cpuTime) ? p.cpuTime : 0;
          totalSec += t;
          byType[p.type] = (byType[p.type] ?? 0) + t;
        }
        sys = { totalSec, byType };
      } catch {
        sys = null;
      }
    }
    /** @type {number|null} */
    let pageTaskSec = null;
    if (pageCdp) {
      try {
        const res = await pageCdp.send('Performance.getMetrics');
        const task = (res.metrics ?? []).find((m) => m.name === 'TaskDuration');
        if (task && typeof task.value === 'number') pageTaskSec = task.value;
      } catch {
        pageTaskSec = null;
      }
    }
    return { atMs: Date.now(), sys, pageTaskSec };
  };

  return {
    read,
    async close() {
      await pageCdp?.detach().catch(() => undefined);
      await browserCdp?.detach().catch(() => undefined);
    },
  };
}

/**
 * Runs one 60 s recording of `bench/sop-fixture.html`, waits for tidy remux, extracts sizes,
 * computes WebCodecs/mediabunny luma SSIM vs reference, and saves 3 small-text PNG crops.
 * @param {{
 *   cfg: typeof VIDEO_CONFIGS[number] | typeof REF_CONFIG,
 *   quality: 'high' | 'standard',
 *   serverOrigin: string,
 *   executablePath: string | undefined,
 *   durationS: number,
 *   isReference: boolean,
 * }} opts
 */
async function runVideoConfig({ cfg, quality, serverOrigin, executablePath, durationS, isReference, rep = 1 }) {
  const runId = isReference ? `${cfg.id}-${quality}` : `${cfg.id}-${quality}-r${rep}`;
  console.log(`\n[video] Starting ${runId} (${cfg.label}, quality=${quality}, duration=${durationS}s)...`);

  const { dir, extensionId } = await buildBenchExtension(cfg);
  const { context, serviceWorker, profileDir } = await launchBenchContext(dir, extensionId, executablePath);
  const browserVersion = context.browser()?.version() ?? 'unknown';

  try {
    const page = await context.newPage();
    await page.setViewportSize({ width: 1920, height: 1080 });
    const url = `${serverOrigin}/sop-fixture.html?run=${encodeURIComponent(runId)}`;
    await page.goto(url, { waitUntil: 'load' });
    const dims = await page.evaluate(() => [innerWidth, innerHeight, devicePixelRatio]);
    if (dims[0] !== 1920 || dims[1] !== 1080 || dims[2] !== 1) {
      throw new Error(`Expected 1920x1080 DPR 1 viewport, got ${JSON.stringify(dims)}`);
    }

    // Gesture click + start quiet speech-cadence audio so Opus->AAC tidy remux is exercised.
    await page.mouse.click(500, 12);
    await page.evaluate(() => /** @type {any} */ (window).__startAudio());
    await pollUntil(
      () => page.evaluate(() => /** @type {any} */ (window).__audioState() === 'running'),
      { timeoutMs: 5000, message: 'fixture audio running' },
    );

    const tabId = await tabIdOf(serviceWorker, url);
    const popup = await openSender(context, extensionId, 'popup');
    const cpuMeter = await createCpuMeter(context, page);

    const { sessionId, videoId } = await ask(popup, 'sw', 'sw/rec-start', {
      options: tabOptions({ tabAudio: true, quality }),
      tabId,
      streamId: null,
    });
    await waitForRec(popup, (r) => r?.state === 'recording', 'recording');
    await page.bringToFront();

    // Warm-up pre-roll so the blue sync marker is recorded cleanly before t=0 flip.
    await delay(400);
    const cpuStart = await cpuMeter.read();
    await page.evaluate((ms) => /** @type {any} */ (window).__startSop(ms), Math.round(durationS * 1000));

    await pollUntil(
      () => page.evaluate(() => /** @type {any} */ (window).__sopDone === true),
      { timeoutMs: Math.round((durationS + 25) * 1000), intervalMs: 100, message: 'SOP timeline completion' },
    );
    // Small tail buffer so the final sample timestamp is well inside the recorded file.
    await delay(300);
    const cpuEnd = await cpuMeter.read();
    const rafStats = await page.evaluate(() => /** @type {any} */ (window).__sopStats());
    await cpuMeter.close();

    await ask(popup, 'offscreen', 'off/command', { sessionId, command: 'stop', reason: 'stopped' });
    await waitForRec(popup, (r) => r === null, 'idle after stop', 20_000);

    // Wait for the tidy remux pass (original.webm -> final.mp4).
    await pollUntil(async () => (await videoRecord(popup, videoId))?.finalEditsVersion === 0, {
      timeoutMs: 90_000,
      intervalMs: 200,
      message: 'tidy pass completion',
    });

    // Close any auto-opened review tabs so decoders are free for SSIM evaluation.
    for (const p of context.pages()) {
      if (p.url().includes('src/review/')) await p.close().catch(() => undefined);
    }

    const rec = await videoRecord(popup, videoId);
    const wallS = Math.max(0.1, (cpuEnd.atMs - cpuStart.atMs) / 1000);
    const totalCpuPct =
      cpuStart.sys && cpuEnd.sys ? ((cpuEnd.sys.totalSec - cpuStart.sys.totalSec) / wallS) * 100 : null;
    const pageTaskPct =
      cpuStart.pageTaskSec !== null && cpuEnd.pageTaskSec !== null
        ? ((cpuEnd.pageTaskSec - cpuStart.pageTaskSec) / wallS) * 100
        : null;

    // Decode with WebCodecs/mediabunny in the browser, compute SSIM, and export crops + final file.
    const evalResult = await popup.evaluate(
      async ({ videoId, serverOrigin, runId, isReference, refFile, sampleTimestamps, cropSpecs, syncProbe, durationS }) => {
        const root = await navigator.storage.getDirectory();
        const dir = await (await root.getDirectoryHandle('videos')).getDirectoryHandle(videoId);

        /** @param {string[]} names */
        const openFirst = async (names) => {
          for (const name of names) {
            try {
              return await (await dir.getFileHandle(name)).getFile();
            } catch {
              // Try next extension.
            }
          }
          return null;
        };

        const originalFile = await openFirst(['original.webm', 'original.mp4']);
        const finalFile = await openFirst(['final.mp4', 'final.webm']);
        if (!originalFile || !finalFile) {
          throw new Error(`Missing media files in OPFS (original=${Boolean(originalFile)}, final=${Boolean(finalFile)})`);
        }

        /** @param {string} relName @param {Blob} blob */
        const upload = async (relName, blob) => {
          const res = await fetch(`${serverOrigin}/bench-upload?name=${encodeURIComponent(relName)}`, {
            method: 'POST',
            body: blob,
          });
          if (!res.ok) throw new Error(`upload ${relName} failed: HTTP ${res.status}`);
        };

        const finalExt = finalFile.name.endsWith('.mp4') ? '.mp4' : '.webm';
        await upload(isReference ? refFile : `${runId}-final${finalExt}`, finalFile);

        const mb = await import(chrome.runtime.getURL('vendor/mediabunny.js'));
        const ssimMod = await import(chrome.runtime.getURL('src/popup/bench-ssim.js'));

        const candInput = new mb.Input({ source: new mb.BlobSource(finalFile), formats: mb.ALL_FORMATS });
        /** @type {any} */
        let refInput = null;

        try {
          const candVideo = await candInput.getPrimaryVideoTrack();
          if (!candVideo) throw new Error('Candidate has no video track');
          const candAudio = await candInput.getPrimaryAudioTrack();
          const candFirstTs = await candVideo.getFirstTimestamp();
          const candDurationS = await candVideo.computeDuration();
          const candStats = await candVideo.computePacketStats();
          const candW = candVideo.displayWidth;
          const candH = candVideo.displayHeight;

          /**
           * Locates the first frame where the top-left 24x24 sync marker flips blue -> orange.
           * @param {any} track @param {number} firstTs @param {number} dur @param {number} w @param {number} h
           */
          const findSyncT0 = async (track, firstTs, dur, w, h) => {
            const sink = new mb.CanvasSink(track, { width: w, height: h, fit: 'fill', poolSize: 2 });
            const probeTimes = [];
            const maxProbe = Math.min(4.0, Math.max(firstTs + 0.1, dur - 0.1));
            for (let t = firstTs; t <= maxProbe; t += 0.025) {
              probeTimes.push(Math.max(firstTs, Number(t.toFixed(3))));
            }
            const sx = Math.max(2, Math.min(w - 3, Math.round((syncProbe.x / syncProbe.refWidth) * w)));
            const sy = Math.max(2, Math.min(h - 3, Math.round((syncProbe.y / syncProbe.refHeight) * h)));
            const patch = new OffscreenCanvas(5, 5);
            const pctx = /** @type {OffscreenCanvasRenderingContext2D} */ (
              patch.getContext('2d', { willReadFrequently: true })
            );
            for await (const wrapped of sink.canvasesAtTimestamps(probeTimes)) {
              if (!wrapped) continue;
              pctx.drawImage(wrapped.canvas, sx - 2, sy - 2, 5, 5, 0, 0, 5, 5);
              const px = pctx.getImageData(2, 2, 1, 1).data;
              if ((px[0] ?? 0) - (px[2] ?? 0) > 80) {
                return { t0: wrapped.timestamp, found: true };
              }
            }
            return { t0: firstTs + 0.4, found: false };
          };

          const candSync = await findSyncT0(candVideo, candFirstTs, candDurationS, candW, candH);

          // Extract and upload 3 small-text PNG crops from the candidate (and from the reference).
          const activeCrops = cropSpecs.filter((c) => c.timeS <= durationS - 0.5);
          const cropTimes = activeCrops.map((c) =>
            Math.min(Math.max(candFirstTs, candDurationS - 0.05), candSync.t0 + c.timeS),
          );
          const cropSink = new mb.CanvasSink(candVideo, { width: candW, height: candH, fit: 'fill', poolSize: 2 });
          const savedCrops = [];
          let ci = 0;
          for await (const wrapped of cropSink.canvasesAtTimestamps(cropTimes)) {
            const spec = activeCrops[ci];
            ci += 1;
            if (!wrapped || !spec) continue;
            const scaleX = candW / 1920;
            const scaleY = candH / 1080;
            const cx = Math.max(0, Math.round(spec.x * scaleX));
            const cy = Math.max(0, Math.round(spec.y * scaleY));
            const cw = Math.max(16, Math.min(candW - cx, Math.round(spec.width * scaleX)));
            const ch = Math.max(16, Math.min(candH - cy, Math.round(spec.height * scaleY)));
            const cropCanvas = new OffscreenCanvas(cw, ch);
            const cctx = /** @type {OffscreenCanvasRenderingContext2D} */ (cropCanvas.getContext('2d'));
            cctx.drawImage(wrapped.canvas, cx, cy, cw, ch, 0, 0, cw, ch);
            const png = await cropCanvas.convertToBlob({ type: 'image/png' });
            const rel = `crops/${runId}-${spec.name}.png`;
            await upload(rel, png);
            savedCrops.push(rel);
          }

          let ssim = null;
          if (!isReference) {
            const refRes = await fetch(`${serverOrigin}/bench-out/${encodeURIComponent(refFile)}`);
            if (!refRes.ok) throw new Error(`Could not fetch reference ${refFile}: HTTP ${refRes.status}`);
            const refBlob = await refRes.blob();
            refInput = new mb.Input({ source: new mb.BlobSource(refBlob), formats: mb.ALL_FORMATS });
            const refVideo = await refInput.getPrimaryVideoTrack();
            if (!refVideo) throw new Error('Reference has no video track');
            const refFirstTs = await refVideo.getFirstTimestamp();
            const refDurationS = await refVideo.computeDuration();
            const refSync = await findSyncT0(refVideo, refFirstTs, refDurationS, candW, candH);

            const activeSamples = sampleTimestamps.filter((s) => s <= durationS - 0.5);
            const refTimes = activeSamples.map((s) =>
              Math.min(Math.max(refFirstTs, refDurationS - 0.05), refSync.t0 + s),
            );
            const candTimes = activeSamples.map((s) =>
              Math.min(Math.max(candFirstTs, candDurationS - 0.05), candSync.t0 + s),
            );

            const refSink = new mb.CanvasSink(refVideo, { width: candW, height: candH, fit: 'fill', poolSize: 2 });
            const candSink = new mb.CanvasSink(candVideo, { width: candW, height: candH, fit: 'fill', poolSize: 2 });
            const scratchRef = new OffscreenCanvas(candW, candH);
            const scratchCand = new OffscreenCanvas(candW, candH);
            const rCtx = /** @type {OffscreenCanvasRenderingContext2D} */ (
              scratchRef.getContext('2d', { willReadFrequently: true })
            );
            const cCtx = /** @type {OffscreenCanvasRenderingContext2D} */ (
              scratchCand.getContext('2d', { willReadFrequently: true })
            );

            const refIter = refSink.canvasesAtTimestamps(refTimes);
            const candIter = candSink.canvasesAtTimestamps(candTimes);
            const scores = [];
            const settledScores = [];

            for (let i = 0; i < activeSamples.length; i += 1) {
              const [rNext, cNext] = await Promise.all([refIter.next(), candIter.next()]);
              const rWrap = rNext.value;
              const cWrap = cNext.value;
              if (!rWrap || !cWrap) continue;
              rCtx.drawImage(rWrap.canvas, 0, 0, candW, candH);
              cCtx.drawImage(cWrap.canvas, 0, 0, candW, candH);
              const rData = rCtx.getImageData(0, 0, candW, candH).data;
              const cData = cCtx.getImageData(0, 0, candW, candH).data;
              const score = ssimMod.computeLumaSSIM(rData, cData, candW, candH);
              scores.push(score);
              if (ssimMod.isSettledTextTime(activeSamples[i])) settledScores.push(score);
            }

            ssim = {
              sampledFrames: scores.length,
              mean: ssimMod.mean(scores),
              p5: ssimMod.percentile(scores, 0.05),
              min: scores.length > 0 ? Math.min(...scores) : 0,
              settledTextMean: ssimMod.mean(settledScores),
              settledTextP5: ssimMod.percentile(settledScores, 0.05),
              refSyncT0: refSync.t0,
              refSyncFound: refSync.found,
              candSyncT0: candSync.t0,
              candSyncFound: candSync.found,
            };
          }

          return {
            originalName: originalFile.name,
            originalBytes: originalFile.size,
            finalName: finalFile.name,
            finalBytes: finalFile.size,
            durationS: candDurationS,
            width: candW,
            height: candH,
            videoCodec: candVideo.codec ?? '',
            audioCodec: candAudio?.codec ?? '',
            packetCount: candStats.packetCount ?? 0,
            avgFps: candStats.averagePacketRate ?? 0,
            avgVideoBps: candStats.averageBitrate ?? 0,
            syncT0: candSync.t0,
            syncFound: candSync.found,
            savedCrops,
            ssim,
          };
        } finally {
          refInput?.dispose();
          candInput.dispose();
        }
      },
      {
        videoId,
        serverOrigin,
        runId,
        isReference,
        refFile: REF_FILE,
        sampleTimestamps: [...SAMPLE_TIMESTAMPS],
        cropSpecs: CROP_SPECS.map((c) => ({ ...c })),
        syncProbe: { ...SYNC_PROBE },
        durationS,
      },
    );

    const durS = Math.max(1, evalResult.durationS || (rec?.durationMs ?? durationS * 1000) / 1000);
    const mbPerMin = (/** @type {number} */ bytes) => (bytes / (1024 * 1024)) / (durS / 60);

    const row = {
      id: cfg.id,
      runId,
      label: cfg.label,
      quality,
      fpsConfig: cfg.fps,
      contentHint: cfg.contentHint || 'none',
      bitrateMode: cfg.bitrateMode || 'default',
      keyFrameMs: cfg.keyFrameMs,
      width: evalResult.width,
      height: evalResult.height,
      durationS: Number(durS.toFixed(2)),
      originalName: evalResult.originalName,
      originalBytes: evalResult.originalBytes,
      originalMbPerMin: Number(mbPerMin(evalResult.originalBytes).toFixed(3)),
      finalName: evalResult.finalName,
      finalBytes: evalResult.finalBytes,
      finalMbPerMin: Number(mbPerMin(evalResult.finalBytes).toFixed(3)),
      videoCodec: evalResult.videoCodec,
      audioCodec: evalResult.audioCodec,
      avgFps: Number(evalResult.avgFps.toFixed(2)),
      avgVideoKbps: Math.round(evalResult.avgVideoBps / 1000),
      ssim: evalResult.ssim,
      cpu: {
        totalChromeCpuPct: totalCpuPct !== null ? Number(totalCpuPct.toFixed(1)) : null,
        pageTaskPct: pageTaskPct !== null ? Number(pageTaskPct.toFixed(1)) : null,
        rafStats,
      },
      savedCrops: evalResult.savedCrops,
      browserVersion,
      recordedAt: new Date().toISOString(),
    };

    const ssimTxt = row.ssim
      ? `meanSSIM=${row.ssim.mean.toFixed(4)} p5SSIM=${row.ssim.p5.toFixed(4)} (textMean=${row.ssim.settledTextMean.toFixed(4)})`
      : 'reference';
    const cpuTxt = row.cpu.totalChromeCpuPct !== null ? `chromeCPU=${row.cpu.totalChromeCpuPct}%` : `pageTask=${row.cpu.pageTaskPct ?? 'n/a'}%`;
    console.log(
      `[video] Done ${runId}: final=${row.finalMbPerMin.toFixed(2)} MiB/min ` +
        `(orig=${row.originalMbPerMin.toFixed(2)} MiB/min), ${row.width}x${row.height}@${row.avgFps}fps, ${ssimTxt}, ${cpuTxt}`,
    );
    return row;
  } finally {
    await context.close().catch(() => undefined);
    await fs.rm(profileDir, { recursive: true, force: true }).catch(() => undefined);
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/**
 * Benchmarks 4 step-picture configurations (plus a Chrome 158 `image/avif` support probe) across
 * 4 real 1920x1080 PNG captures of `bench/sop-fixture.html`, measuring bytes/step and luma SSIM
 * vs a PNG of the exact same processed 1600x900 capture.
 * @param {{ serverOrigin: string, executablePath: string | undefined }} opts
 */
async function runPictureBench({ serverOrigin, executablePath }) {
  console.log('\n[pictures] Starting step-picture benchmark (4 configs + AVIF probe across 4 SOP shots)...');
  const { dir, extensionId } = await buildBenchExtension(VIDEO_CONFIGS[0]);
  const { context, profileDir } = await launchBenchContext(dir, extensionId, executablePath);

  try {
    const page = await context.newPage();
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.goto(`${serverOrigin}/sop-fixture.html`, { waitUntil: 'load' });

    // Capture 4 real 1920x1080 PNGs via Playwright (identical pixel format to captureVisibleTab).
    await fs.mkdir(path.join(OUT_DIR, 'shots'), { recursive: true });
    for (const shot of STEP_SHOTS) {
      await page.evaluate((id) => /** @type {any} */ (window).__showShot(id), shot.id);
      await delay(100);
      const pngBuf = await page.screenshot({ type: 'png' });
      await fs.writeFile(path.join(OUT_DIR, 'shots', `${shot.id}.png`), pngBuf);
    }

    const popup = await openSender(context, extensionId, 'popup');
    const picResult = await popup.evaluate(
      async ({ serverOrigin, shots }) => {
        const { blurRects, makeStepImage } = await import(chrome.runtime.getURL('src/offscreen/step-images.js'));
        const { computeLumaSSIM, mean } = await import(chrome.runtime.getURL('src/popup/bench-ssim.js'));
        const MAX_W = 1600;
        const MAX_BYTES = 1024 * 1024;

        /** @param {OffscreenCanvasRenderingContext2D} ctx @param {number} x @param {number} y @param {number} w @param {number} h @param {number} r */
        const roundRect = (ctx, x, y, w, h, r) => {
          ctx.beginPath();
          ctx.moveTo(x + r, y);
          ctx.arcTo(x + w, y, x + w, y + h, r);
          ctx.arcTo(x + w, y + h, x, y + h, r);
          ctx.arcTo(x, y + h, x, y, r);
          ctx.arcTo(x, y, x + w, y, r);
          ctx.closePath();
        };

        /**
         * Reproduces `makeStepImage`'s exact blur + target ring + 1600 CSS px cap, returning the
         * processed canvas so all 4 codec configs and the reference PNG encode identical pixels.
         */
        const prepareProcessedCanvas = async (pngBlob, shot) => {
          const bitmap = await createImageBitmap(pngBlob);
          const scale = bitmap.width / 1920;
          const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
          const ctx = /** @type {OffscreenCanvasRenderingContext2D} */ (
            canvas.getContext('2d', { alpha: false, willReadFrequently: true })
          );
          ctx.drawImage(bitmap, 0, 0);
          bitmap.close();
          const inflated = shot.privateRects.map((r) => ({
            x: (r.x - 4) * scale,
            y: (r.y - 4) * scale,
            width: (r.width + 8) * scale,
            height: (r.height + 8) * scale,
          }));
          blurRects(canvas, inflated);
          if (shot.ring) {
            const x = (shot.ring.x - 4) * scale;
            const y = (shot.ring.y - 4) * scale;
            const w = (shot.ring.width + 8) * scale;
            const h = (shot.ring.height + 8) * scale;
            roundRect(ctx, x, y, w, h, 6 * scale);
            ctx.lineWidth = 5 * scale;
            ctx.strokeStyle = '#ffffff';
            ctx.stroke();
            roundRect(ctx, x, y, w, h, 6 * scale);
            ctx.lineWidth = 3 * scale;
            ctx.strokeStyle = '#2357c4';
            ctx.stroke();
          }
          const cssW = canvas.width / scale;
          const factor = cssW > MAX_W ? MAX_W / cssW : 1;
          let out = canvas;
          if (factor < 1 || scale > 1) {
            const k = Math.min(1, factor) / Math.max(1, scale);
            out = new OffscreenCanvas(Math.max(1, Math.round(canvas.width * k)), Math.max(1, Math.round(canvas.height * k)));
            /** @type {OffscreenCanvasRenderingContext2D} */ (out.getContext('2d', { alpha: false })).drawImage(
              canvas,
              0,
              0,
              out.width,
              out.height,
            );
          }
          return out;
        };

        /** @param {Blob} blob @param {number} w @param {number} h */
        const decodeToRgba = async (blob, w, h) => {
          const bmp = await createImageBitmap(blob);
          const c = new OffscreenCanvas(w, h);
          const ctx = /** @type {OffscreenCanvasRenderingContext2D} */ (
            c.getContext('2d', { alpha: false, willReadFrequently: true })
          );
          ctx.drawImage(bmp, 0, 0, w, h);
          bmp.close();
          return ctx.getImageData(0, 0, w, h).data;
        };

        const configs = [
          {
            id: 'p0-baseline',
            label: 'Baseline: WebP lossy q=0.82',
            encode: async (c) => {
              let b = await c.convertToBlob({ type: 'image/webp', quality: 0.82 });
              if (b.size > MAX_BYTES) b = await c.convertToBlob({ type: 'image/webp', quality: 0.6 });
              return { blob: b, picked: 'lossy-0.82' };
            },
          },
          {
            id: 'p1-webp-q72',
            label: 'WebP lossy q=0.72',
            encode: async (c) => {
              let b = await c.convertToBlob({ type: 'image/webp', quality: 0.72 });
              if (b.size > MAX_BYTES) b = await c.convertToBlob({ type: 'image/webp', quality: 0.6 });
              return { blob: b, picked: 'lossy-0.72' };
            },
          },
          {
            id: 'p2-webp-lossless',
            label: 'WebP lossless (VP8L, quality=1.0)',
            encode: async (c) => {
              const b = await c.convertToBlob({ type: 'image/webp', quality: 1 });
              return { blob: b, picked: 'lossless' };
            },
          },
          {
            id: 'p3-webp-q77',
            label: 'WebP lossy q=0.77',
            encode: async (c) => {
              let b = await c.convertToBlob({ type: 'image/webp', quality: 0.77 });
              if (b.size > MAX_BYTES) b = await c.convertToBlob({ type: 'image/webp', quality: 0.6 });
              return { blob: b, picked: 'lossy-0.77' };
            },
          },
        ];

        const perConfig = configs.map((cfg) => ({ id: cfg.id, label: cfg.label, shots: [] }));
        const pngReferenceBytes = [];
        const avifProbe = { supported: false, returnedType: '', meanBytes: 0, meanSsim: 0, shots: [] };
        const productionParity = [];

        for (const shot of shots) {
          const res = await fetch(`${serverOrigin}/bench-out/shots/${encodeURIComponent(shot.id)}.png`);
          if (!res.ok) throw new Error(`fetch shot ${shot.id} failed`);
          const rawPng = await res.blob();
          const outCanvas = await prepareProcessedCanvas(rawPng, shot);
          const w = outCanvas.width;
          const h = outCanvas.height;

          // Reference PNG of the exact processed 1600x900 capture.
          const refPng = await outCanvas.convertToBlob({ type: 'image/png' });
          pngReferenceBytes.push(refPng.size);
          const refRgba = await decodeToRgba(refPng, w, h);

          // Verify real production makeStepImage matches p3-hybrid.
          const prodBlob = await makeStepImage(rawPng, {
            privateRects: shot.privateRects,
            ring: shot.ring,
            viewport: { width: 1920, height: 1080 },
          });
          productionParity.push({ shot: shot.id, prodBytes: prodBlob.size, prodType: prodBlob.type });

          // Probe Chrome 158 canvas image/avif support.
          const avifBlob = await outCanvas.convertToBlob({ type: 'image/avif', quality: 0.65 });
          avifProbe.returnedType = avifBlob.type;
          if (avifBlob.type === 'image/avif') {
            avifProbe.supported = true;
            const avifRgba = await decodeToRgba(avifBlob, w, h);
            avifProbe.shots.push({
              shot: shot.id,
              bytes: avifBlob.size,
              ssim: computeLumaSSIM(refRgba, avifRgba, w, h),
            });
          }

          for (let ci = 0; ci < configs.length; ci += 1) {
            const t0 = performance.now();
            const { blob, picked } = await configs[ci].encode(outCanvas);
            const encodeMs = performance.now() - t0;
            const candRgba = await decodeToRgba(blob, w, h);
            const score = computeLumaSSIM(refRgba, candRgba, w, h);
            perConfig[ci].shots.push({
              shot: shot.id,
              bytes: blob.size,
              type: blob.type,
              picked,
              encodeMs: Number(encodeMs.toFixed(1)),
              ssim: score,
            });
          }
        }

        if (avifProbe.supported && avifProbe.shots.length > 0) {
          avifProbe.meanBytes = Math.round(mean(avifProbe.shots.map((s) => s.bytes)));
          avifProbe.meanSsim = mean(avifProbe.shots.map((s) => s.ssim));
        }

        const rows = perConfig.map((entry) => ({
          id: entry.id,
          label: entry.label,
          meanBytes: Math.round(mean(entry.shots.map((s) => s.bytes))),
          meanEncodeMs: Number(mean(entry.shots.map((s) => s.encodeMs)).toFixed(1)),
          meanSsim: mean(entry.shots.map((s) => s.ssim)),
          minSsim: Math.min(...entry.shots.map((s) => s.ssim)),
          shots: entry.shots,
        }));

        return {
          pngMeanBytes: Math.round(mean(pngReferenceBytes)),
          rows,
          avifProbe,
          productionParity,
        };
      },
      { serverOrigin, shots: STEP_SHOTS.map((s) => ({ ...s })) },
    );

    const base = picResult.rows.find((r) => r.id === 'p0-baseline');
    for (const row of picResult.rows) {
      const pct = base ? ((base.meanBytes - row.meanBytes) / base.meanBytes) * 100 : 0;
      const dSsim = base ? row.meanSsim - base.meanSsim : 0;
      console.log(
        `[pictures] ${row.id}: ${(row.meanBytes / 1024).toFixed(1)} KiB/step (${pct >= 0 ? '-' : '+'}${Math.abs(pct).toFixed(1)}%), ` +
          `meanSSIM=${row.meanSsim.toFixed(4)} (delta ${dSsim >= 0 ? '+' : ''}${dSsim.toFixed(4)}), encode=${row.meanEncodeMs}ms`,
      );
    }
    console.log(
      `[pictures] image/avif canvas probe: supported=${picResult.avifProbe.supported} (returned ${picResult.avifProbe.returnedType})`,
    );
    return picResult;
  } finally {
    await context.close().catch(() => undefined);
    await fs.rm(profileDir, { recursive: true, force: true }).catch(() => undefined);
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/**
 * Evaluates verdict string for a video row against baseline & NEON-BRIEF.md targets.
 * @param {any} row
 * @param {any} baseline
 */
function videoVerdict(row, baseline) {
  if (row.id === 'ref-8m') return 'REFERENCE';
  if (row.id === 'v0-baseline') return 'BASELINE';
  if (!baseline) return 'MEASURED (no baseline)';
  const redPct = ((baseline.finalMbPerMin - row.finalMbPerMin) / baseline.finalMbPerMin) * 100;
  const dMean = row.ssim && baseline.ssim ? row.ssim.mean - baseline.ssim.mean : 0;
  const dP5 = row.ssim && baseline.ssim ? row.ssim.p5 - baseline.ssim.p5 : 0;
  const sizeOk = redPct >= TARGETS.videoReductionPct;
  const meanOk = dMean >= -TARGETS.videoMeanSsimDropMax;
  const p5Ok = dP5 >= -TARGETS.videoP5SsimDropMax;
  if (sizeOk && meanOk && p5Ok) return `PASS (${redPct.toFixed(1)}% smaller)`;
  const reasons = [];
  if (!sizeOk) reasons.push(`${redPct.toFixed(1)}% smaller (need 25%)`);
  if (!meanOk) reasons.push(`meanSSIM ${dMean.toFixed(4)}`);
  if (!p5Ok) reasons.push(`p5SSIM ${dP5.toFixed(4)}`);
  return `FAIL (${reasons.join(', ')})`;
}

/**
 * Replaces a marked section inside `bench/REPORT.md` so live measurements persist after every run.
 * @param {string} markdown
 * @param {string} tag
 * @param {string} body
 */
function replaceSection(markdown, tag, body) {
  const start = `<!-- BENCH:${tag}_START -->`;
  const end = `<!-- BENCH:${tag}_END -->`;
  const i = markdown.indexOf(start);
  const j = markdown.indexOf(end);
  if (i === -1 || j === -1 || j < i) return markdown;
  return `${markdown.slice(0, i + start.length)}\n${body}\n${markdown.slice(j)}`;
}

/**
 * Writes `bench/out/results.json` and updates the live tables inside `bench/REPORT.md`.
 * @param {{ video: any[], pictures: any, failures: string[] }} state
 */
async function persistResults(state) {
  await fs.mkdir(OUT_DIR, { recursive: true });
  await fs.writeFile(RESULTS_PATH, JSON.stringify(state, null, 2) + '\n');
  if (!existsSync(REPORT_PATH)) return;

  let md = await fs.readFile(REPORT_PATH, 'utf8');

  // Video table: one row per config and quality, averaged over its repetitions.
  const groups = new Map();
  for (const r of state.video) {
    const key = `${r.id}|${r.quality}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }
  /** @param {any[]} rows @param {(r: any) => number|null|undefined} f */
  const avg = (rows, f) => {
    const v = rows.map(f).filter((x) => typeof x === 'number' && Number.isFinite(x));
    return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
  };
  /** @param {any[]} rows */
  const aggregate = (rows) => ({
    ...rows[0],
    n: rows.length,
    finalMbPerMin: avg(rows, (r) => r.finalMbPerMin) ?? 0,
    originalMbPerMin: avg(rows, (r) => r.originalMbPerMin) ?? 0,
    avgFps: avg(rows, (r) => r.avgFps) ?? 0,
    ssim: rows[0].ssim
      ? {
          mean: avg(rows, (r) => r.ssim?.mean) ?? 0,
          p5: avg(rows, (r) => r.ssim?.p5) ?? 0,
          settledTextMean: avg(rows, (r) => r.ssim?.settledTextMean) ?? 0,
        }
      : null,
    cpu: { totalChromeCpuPct: avg(rows, (r) => r.cpu.totalChromeCpuPct), pageTaskPct: avg(rows, (r) => r.cpu.pageTaskPct) },
    spread: rows.length > 1 ? Math.max(...rows.map((r) => r.finalMbPerMin)) - Math.min(...rows.map((r) => r.finalMbPerMin)) : 0,
  });
  const aggs = [...groups.values()].map(aggregate);
  const baseHigh = aggs.find((r) => r.id === 'v0-baseline' && r.quality === 'high');
  const baseStd = aggs.find((r) => r.id === 'v0-baseline' && r.quality === 'standard');
  const vLines = [
    '| Config | Quality | n | Final MiB/min (spread) | Orig MiB/min | Delta vs Base | Mean SSIM | p5 SSIM | Settled Text SSIM | Chrome CPU % | Verdict |',
    '|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---|',
  ];
  for (const r of aggs) {
    const base = r.quality === 'standard' ? baseStd : baseHigh;
    const delta =
      base && r.id !== 'ref-8m' && r.id !== 'v0-baseline'
        ? `${(((r.finalMbPerMin - base.finalMbPerMin) / base.finalMbPerMin) * 100).toFixed(1)}%`
        : '—';
    const mSsim = r.ssim ? r.ssim.mean.toFixed(4) : '1.0000 (ref)';
    const p5Ssim = r.ssim ? r.ssim.p5.toFixed(4) : '1.0000 (ref)';
    const tSsim = r.ssim ? r.ssim.settledTextMean.toFixed(4) : '—';
    const cpu = r.cpu.totalChromeCpuPct !== null ? r.cpu.totalChromeCpuPct.toFixed(1) : 'n/a';
    vLines.push(
      `| \`${r.id}\` (${r.label}) | ${r.quality} | ${r.n} | ${r.finalMbPerMin.toFixed(2)} (${r.spread.toFixed(2)}) | ${r.originalMbPerMin.toFixed(2)} | ${delta} | ${mSsim} | ${p5Ssim} | ${tSsim} | ${cpu} | ${videoVerdict(r, base)} |`,
    );
  }
  if (state.video.length > 0) md = replaceSection(md, 'VIDEO_TABLE', vLines.join('\n'));

  // Picture table
  if (state.pictures) {
    const pBase = state.pictures.rows.find((r) => r.id === 'p0-baseline');
    const pLines = [
      `Reference PNG mean size (1600x900 processed): **${(state.pictures.pngMeanBytes / 1024).toFixed(1)} KiB/step**.`,
      `Chrome \`image/avif\` canvas probe: **${state.pictures.avifProbe.supported ? `supported (${(state.pictures.avifProbe.meanBytes / 1024).toFixed(1)} KiB/step, mean SSIM ${state.pictures.avifProbe.meanSsim.toFixed(4)})` : `unsupported (fell back to \`${state.pictures.avifProbe.returnedType}\`)`}**.`,
      '',
      '| Config | Mean KiB/step | Delta vs Base | Mean SSIM | Min SSIM | Delta SSIM | Encode ms | Verdict |',
      '|---|---:|---:|---:|---:|---:|---:|---|',
    ];
    for (const r of state.pictures.rows) {
      const redPct = pBase ? ((pBase.meanBytes - r.meanBytes) / pBase.meanBytes) * 100 : 0;
      const dSsim = pBase ? r.meanSsim - pBase.meanSsim : 0;
      let verdict = 'BASELINE';
      if (r.id !== 'p0-baseline' && pBase) {
        const sizeOk = redPct >= TARGETS.pictureReductionPct;
        const ssimOk = dSsim >= -TARGETS.pictureSsimDropMax;
        verdict = sizeOk && ssimOk ? `PASS (-${redPct.toFixed(1)}%)` : `FAIL (${redPct.toFixed(1)}% smaller, dSSIM ${dSsim.toFixed(4)})`;
      }
      pLines.push(
        `| \`${r.id}\` (${r.label}) | ${(r.meanBytes / 1024).toFixed(1)} | ${r.id === 'p0-baseline' ? '—' : `${(-redPct).toFixed(1)}%`} | ${r.meanSsim.toFixed(4)} | ${r.minSsim.toFixed(4)} | ${r.id === 'p0-baseline' ? '—' : `${dSsim >= 0 ? '+' : ''}${dSsim.toFixed(4)}`} | ${r.meanEncodeMs} | ${verdict} |`,
      );
    }
    md = replaceSection(md, 'PICTURE_TABLE', pLines.join('\n'));
  }

  // Failures
  if (state.failures.length > 0) {
    md = replaceSection(md, 'FAILURES', state.failures.map((f) => `- ${f}`).join('\n'));
  }

  await fs.writeFile(REPORT_PATH, md);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const durationS = Number(args['duration'] ?? 60);
  const videoOnly = Boolean(args['video-only']);
  const picturesOnly = Boolean(args['pictures-only']);
  const forceRef = Boolean(args['force-ref']);
  const reps = Math.max(1, Number(args['reps'] ?? 1));
  const selectedIds = typeof args['configs'] === 'string'
    ? new Set(args['configs'].split(',').map((s) => s.trim()).filter(Boolean))
    : null;

  const executablePath = resolveChromiumExecutable();
  console.log(`Shuttle benchmark harness — Chromium: ${executablePath ?? '(Playwright default chromium)'}`);

  /** @type {{ video: any[], pictures: any, failures: string[] }} */
  let state = { video: [], pictures: null, failures: [] };
  if (existsSync(RESULTS_PATH)) {
    try {
      const prev = JSON.parse(await fs.readFile(RESULTS_PATH, 'utf8'));
      if (prev && typeof prev === 'object') {
        state = {
          video: Array.isArray(prev.video) ? prev.video : [],
          pictures: prev.pictures ?? null,
          failures: Array.isArray(prev.failures) ? prev.failures : [],
        };
      }
    } catch {
      // Ignore corrupt prior results file and start fresh.
    }
  }
  /** @param {any} row */
  const upsertVideo = (row) => {
    const idx = state.video.findIndex((r) => r.runId === row.runId);
    if (idx >= 0) state.video[idx] = row;
    else state.video.push(row);
  };
  if (args['report-only']) {
    await persistResults(state);
    console.log('REPORT.md tables re-rendered from bench/out/results.json');
    return;
  }
  const server = await startBenchServer();

  try {
    if (!picturesOnly) {
      const refPath = path.join(OUT_DIR, REF_FILE);
      if (forceRef || !existsSync(refPath)) {
        try {
          const refRow = await runVideoConfig({
            cfg: REF_CONFIG,
            quality: 'high',
            serverOrigin: server.origin,
            executablePath,
            durationS,
            isReference: true,
          });
          upsertVideo(refRow);
          await persistResults(state);
        } catch (err) {
          const msg = `ref-8m-high failed: ${err instanceof Error ? err.message : String(err)}`;
          console.error(msg);
          state.failures.push(msg);
          await persistResults(state);
          throw err;
        }
      } else {
        console.log(`[video] Reusing cached reference ${refPath} (pass --force-ref to re-record).`);
      }

      const queue = selectedIds ? VIDEO_CONFIGS.filter((c) => selectedIds.has(c.id)) : VIDEO_CONFIGS;
      for (const cfg of queue) {
        for (const quality of cfg.qualities) {
          for (let rep = 1; rep <= reps; rep += 1) {
            try {
              const row = await runVideoConfig({
                rep,
                cfg,
                quality: /** @type {'high'|'standard'} */ (quality),
                serverOrigin: server.origin,
                executablePath,
                durationS,
                isReference: false,
              });
              upsertVideo(row);
              await persistResults(state);
            } catch (err) {
              const msg = `${cfg.id}-${quality}-r${rep} failed: ${err instanceof Error ? err.message : String(err)}`;
              console.error(msg);
              state.failures.push(msg);
              await persistResults(state);
            }
          }
        }
      }
    }

    if (!videoOnly) {
      try {
        state.pictures = await runPictureBench({ serverOrigin: server.origin, executablePath });
        await persistResults(state);
      } catch (err) {
        const msg = `step-pictures benchmark failed: ${err instanceof Error ? err.message : String(err)}`;
        console.error(msg);
        state.failures.push(msg);
        await persistResults(state);
      }
    }

    console.log(`\nBenchmark finished. Results written to:\n  - ${RESULTS_PATH}\n  - ${REPORT_PATH}\n  - ${CROPS_DIR}`);
  } finally {
    await server.stop();
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
