// @ts-check
/**
 * Step pictures at two WebP qualities, for reading by a person and by an AI (REPORT.md 4.3).
 *
 *   node bench/quality.mjs            makes bench/out/quality/ (git-ignored)
 *   node bench/quality.mjs --score    scores bench/out/quality/readings.json against truth.json
 *
 * Seven kinds of page, each at device pixel ratio 1 and 2 (a window 1280 CSS px wide), and two of them again
 * 1920 CSS px wide (stored at 1600). Every page has ten random strings made of look-alike characters at 10, 11 and
 * 12 px. The capture is the extension's own `captureVisibleTab`, the picture its own
 * `makeStepImage`, with only the quality number changed in a temporary copy.
 *
 * `readings.json`: `{ "<capture id>": { "82": string[10], "77": string[10] } }`, written by the
 * reader before truth.json is opened.
 */

import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { buildExtension } from '../e2e/build-extension.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(HERE, 'out', 'quality');
const QUALITIES = /** @type {const} */ ([82, 77]);
const KINDS = ['table', 'small', 'grey', 'buttons', 'dark', 'code', 'photo'];
const CAPTURES = [
  ...KINDS.map((kind) => ({ kind, dpr: 1, width: 1280 })),
  ...KINDS.map((kind) => ({ kind, dpr: 2, width: 1280 })),
  { kind: 'table', dpr: 1, width: 1920 },
  { kind: 'grey', dpr: 1, width: 1920 },
].map((c) => ({ ...c, id: `${c.kind}-${c.dpr}x-${c.width}` }));

/** @param {string} set @param {number} n */
const pick = (set, n) => Array.from({ length: n }, () => set[Math.floor(Math.random() * set.length)]).join('');
/** Ten strings: codes of look-alikes, amounts, and mixed ones. */
function secrets() {
  const amount = () => `${pick('1356890', 1)},${pick('0135689', 3)}.${pick('0135689', 2)}`;
  const code = () => `${pick('O0B8S5', 4)}-${pick('1lI', 3)}${pick('5S8B', 2)}`;
  const mixed = () => pick('0O1lI5S8B.,2Z6G', 9);
  return [code(), amount(), mixed(), code(), amount(), mixed(), code(), amount(), mixed(), amount()];
}

/** @param {string} kind @param {string[]} s */
function pageHtml(kind, s) {
  /** @param {number} i */
  const px = (i) => 10 + (i % 3);
  const word = () => ['Northwind', 'Weekly report', 'Paid', 'Pending review', 'Acme GmbH', 'Transfer', 'Lisbon', 'Archived'][Math.floor(Math.random() * 8)];
  const colours = ['#d92d20;color:#ffd6d1', '#1d4ed8;color:#9ec5ff', '#067647;color:#9ff0c4', '#7a2ed6;color:#ffc2f4', '#f79009;color:#7a1f00'];
  /** @param {string} css @param {number} rows */
  const table = (css, rows) =>
    `<table style="border-collapse:collapse;width:100%;${css}">${Array.from({ length: rows }, (_, r) => {
      const i = r % 3 === 1 ? (r - 1) / 3 : -1;
      const size = i >= 0 && i < 10 ? px(i) : 12;
      return `<tr style="font-size:${size}px">${Array.from({ length: 8 }, (_, c) => `<td style="border:1px solid #8884;padding:3px 6px">${c === 3 && i >= 0 && i < 10 ? `<b style="font-weight:400" data-n="${i}">${i}: ${s[i]}</b>` : c % 3 === 0 ? (Math.random() * 9999).toFixed(2) : word()}</td>`).join('')}</tr>`;
    }).join('')}</table>`;
  /** @param {(i: number) => string} style */
  const list = (style) => s.map((v, i) => `<div style="font-size:${px(i)}px;padding:6px 0"><span data-n="${i}" style="${style(i)}">${i}: ${v}</span> ${word()} ${word()}</div>`).join('');
  const body = {
    table: () => table('', 31),
    small: () => `<p style="font-size:11px">${Array.from({ length: 160 }, word).join(' ')}</p>${list(() => '')}<p style="font-size:10px">${Array.from({ length: 260 }, word).join(' ')}</p>`,
    grey: () => `<h1>Account</h1>${list((i) => `color:${['#9aa0a6', '#a8adb3', '#b3b8be'][i % 3]}`)}<p style="color:#a8adb3;font-size:11px">${Array.from({ length: 200 }, word).join(' ')}</p>`,
    buttons: () => `<h1>Actions</h1>${list((i) => `display:inline-block;padding:5px 12px;border-radius:4px;background:${colours[i % 5]}`)}`,
    dark: () => table('color:#c3cad6', 31),
    code: () => `<pre style="font:12px/1.5 Consolas,monospace;margin:0">${s.map((v, i) => `<span style="color:#7a2ed6">const</span> <span style="color:#0a5">field${i}</span> = <span data-n="${i}" style="color:#b42318;font-size:${px(i)}px">${i}: ${v}</span>; <span style="color:#889">// ${word()}</span>\n<span style="color:#1d4ed8">if</span> (row.total &gt;= ${(Math.random() * 999).toFixed(3)}) { send('${word()}'); }\n`).join('')}</pre>`,
    photo: () => `<canvas id="c" width="1280" height="620" style="width:100%"></canvas><div style="position:absolute;top:60px;left:60px;color:#fff">${list(() => 'background:#0006;padding:2px 6px')}</div>`,
  }[/** @type {'table'} */ (kind)]();
  const dark = kind === 'dark' ? 'background:#12161d;color:#c3cad6' : 'background:#fff;color:#1b2430';
  return `<!doctype html><meta charset="utf-8"><title>${kind}</title><style>body{margin:0;padding:16px 24px;font-family:"Segoe UI",system-ui,sans-serif;${dark}}h1{font-size:20px}</style>${body}<script>
const c=document.getElementById('c');if(c){const x=c.getContext('2d'),w=c.width,h=c.height,im=x.createImageData(w,h);
const g=(s)=>{const n=Math.ceil(w/s)+2,m=Math.ceil(h/s)+2,a=Float32Array.from({length:n*m},Math.random);return(px,py)=>{const X=px/s,Y=py/s,i=X|0,j=Y|0,f=X-i,k=Y-j;return(a[j*n+i]*(1-f)+a[j*n+i+1]*f)*(1-k)+(a[(j+1)*n+i]*(1-f)+a[(j+1)*n+i+1]*f)*k}};
const o=[[260,1],[90,.5],[30,.28],[9,.16],[3,.1]].map(([s,a])=>[g(s),a]),q=g(180);
for(let y=0;y<h;y++)for(let X=0;X<w;X++){let v=0;for(const[f,a]of o)v+=f(X,y)*a;v/=2.04;const t=q(X,y),i=(y*w+X)*4;im.data[i]=255*(v*.7+t*.35);im.data[i+1]=255*(v*.85+.05);im.data[i+2]=255*(v*.6+(1-t)*.4);im.data[i+3]=255}x.putImageData(im,0,0)}</script>`;
}

async function make() {
  await fs.rm(OUT, { recursive: true, force: true });
  await fs.mkdir(OUT, { recursive: true });
  /** @type {Record<string, string[]>} */
  const truth = {};
  for (const c of CAPTURES) truth[c.id] = secrets();
  await fs.writeFile(path.join(OUT, 'truth.json'), JSON.stringify(truth, null, 1));

  const { dir, extensionId } = await buildExtension();
  const source = await fs.readFile(path.join(dir, 'src/offscreen/step-images.js'), 'utf8');
  if (!source.includes('quality: 0.82')) throw new Error('step-images.js has no quality 0.82 to change');
  for (const q of QUALITIES) await fs.writeFile(path.join(dir, `src/offscreen/bench-q${q}.js`), source.replace('quality: 0.82', `quality: 0.${q}`));
  await fs.writeFile(path.join(dir, 'src/offscreen/bench-ref.js'), source.replace("type: 'image/webp', quality: 0.82", "type: 'image/png'").replace('blob.size > MAX_BYTES', 'false'));
  await fs.copyFile(path.join(HERE, 'ssim.js'), path.join(dir, 'src/offscreen/bench-ssim.js'));

  const server = http.createServer((req, res) => {
    const c = CAPTURES.find((x) => `/${x.id}` === req.url);
    res.writeHead(c ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' });
    res.end(c ? pageHtml(c.kind, /** @type {string[]} */ (truth[c.id])) : '');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
  const rows = [];
  try {
    for (const c of CAPTURES) {
      const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'shuttle-quality-'));
      const exe = process.env['SHUTTLE_CHROMIUM_PATH'];
      const context = await chromium.launchPersistentContext(profile, {
        ...(exe && existsSync(exe) ? { executablePath: exe } : { channel: 'chromium' }),
        headless: true,
        viewport: null,
        args: [`--disable-extensions-except=${dir}`, `--load-extension=${dir}`, `--force-device-scale-factor=${c.dpr}`, `--window-size=${c.width},${c.width === 1280 ? 900 : 1100}`],
      });
      try {
        const page = await context.newPage();
        const ext = await context.newPage();
        await ext.goto(`chrome-extension://${extensionId}/src/popup/e2e-blank.html`);
        await page.goto(`${origin}/${c.id}`);
        // The welcome page opens by itself after the install and would come in front.
        for (let i = 0; i < 100 && !context.pages().some((p) => p.url().includes('/welcome/')); i += 1) await page.waitForTimeout(50);
        await page.bringToFront();
        await page.waitForTimeout(600);
        const view = await page.evaluate(() => ({ title: document.title, width: innerWidth, height: innerHeight, dpr: devicePixelRatio, boxes: [...document.querySelectorAll('[data-n]')].map((e) => e.getBoundingClientRect()).map((r) => ({ x: r.x, y: r.y, width: r.width, height: r.height })) }));
        const r = await ext.evaluate(async (v) => {
          const load = (/** @type {string} */ f) => import(chrome.runtime.getURL(`src/offscreen/${f}.js`));
          const shot = atob((await chrome.tabs.captureVisibleTab({ format: 'png' })).split(',')[1] ?? '');
          const [front] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
          if (front?.title !== v.title) throw new Error(`another tab is in front: ${front?.title}`);
          const png = new Blob([Uint8Array.from(shot, (ch) => ch.charCodeAt(0))], { type: 'image/png' });
          const o = { privateRects: [], ring: v.boxes[4] ?? null, viewport: v };
          /** @type {Record<string, Blob>} */
          const blobs = {};
          for (const k of ['ref', 'q82', 'q77']) blobs[k] = await (await load(`bench-${k}`)).makeStepImage(png, o);
          const { computeLumaSSIM } = await load('bench-ssim');
          /** @param {Blob} b */
          const url = async (b) => {
            const bytes = new Uint8Array(await b.arrayBuffer());
            let s = '';
            for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
            return btoa(s);
          };
          /** @type {Record<string, ImageBitmap>} */
          const maps = {};
          for (const [k, b] of Object.entries(blobs)) maps[k] = await createImageBitmap(b);
          const { width: w, height: h } = /** @type {ImageBitmap} */ (maps['ref']);
          /** @param {string} k @param {number} x @param {number} y @param {number} cw @param {number} ch */
          const draw = (k, x, y, cw, ch) => {
            const cv = new OffscreenCanvas(cw, ch);
            const g = /** @type {OffscreenCanvasRenderingContext2D} */ (cv.getContext('2d'));
            g.drawImage(/** @type {ImageBitmap} */ (maps[k]), -x, -y);
            return cv;
          };
          const px = (/** @type {string} */ k) => /** @type {OffscreenCanvasRenderingContext2D} */ (draw(k, 0, 0, w, h).getContext('2d')).getImageData(0, 0, w, h).data;
          const ref = px('ref');
          const k = w / v.width;
          const xs = v.boxes.map((b) => b.x * k);
          const ys = v.boxes.map((b) => b.y * k);
          const cx = Math.max(0, Math.round(Math.min(...xs)) - 12);
          const cy = Math.max(0, Math.round(Math.min(...ys)) - 10);
          const cw = Math.min(w - cx, 330);
          const ch = Math.min(h - cy, Math.round(Math.max(...ys)) - cy + 30);
          // Same place, 0.82 left and 0.77 right: at 100%, and the top part at 200%.
          const pair = async (/** @type {number} */ zoom, /** @type {number} */ height) => {
            const out = new OffscreenCanvas((cw * 2 + 8) * zoom, height * zoom);
            const g = /** @type {OffscreenCanvasRenderingContext2D} */ (out.getContext('2d'));
            g.imageSmoothingEnabled = false;
            g.fillStyle = '#f0f';
            g.fillRect(0, 0, out.width, out.height);
            g.drawImage(draw('q82', cx, cy, cw, height), 0, 0, cw * zoom, height * zoom);
            g.drawImage(draw('q77', cx, cy, cw, height), (cw + 8) * zoom, 0, cw * zoom, height * zoom);
            return url(await out.convertToBlob({ type: 'image/png' }));
          };
          return {
            size: `${w}x${h}`,
            bytes: { 82: blobs['q82']?.size ?? 0, 77: blobs['q77']?.size ?? 0 },
            ssim: { 82: computeLumaSSIM(ref, px('q82'), w, h), 77: computeLumaSSIM(ref, px('q77'), w, h) },
            files: {
              'read-82.png': await url(await draw('q82', cx, cy, cw, ch).convertToBlob()),
              'read-77.png': await url(await draw('q77', cx, cy, cw, ch).convertToBlob()),
              'pair-100.png': await pair(1, ch),
              'pair-200.png': await pair(2, Math.min(ch, 170)),
              'full-82.webp': await url(/** @type {Blob} */ (blobs['q82'])),
              'full-77.webp': await url(/** @type {Blob} */ (blobs['q77'])),
            },
          };
        }, view);
        for (const [name, b64] of Object.entries(r.files)) await fs.writeFile(path.join(OUT, `${c.id}-${name}`), Buffer.from(b64, 'base64'));
        rows.push({ id: c.id, dpr: view.dpr, size: r.size, bytes: r.bytes, ssim: r.ssim });
        console.log(`${c.id}: dpr ${view.dpr}, ${r.size}, ${(r.bytes[82] / 1024).toFixed(1)} -> ${(r.bytes[77] / 1024).toFixed(1)} KiB, SSIM ${r.ssim[82].toFixed(4)} -> ${r.ssim[77].toFixed(4)}`);
      } finally {
        await context.close();
        await fs.rm(profile, { recursive: true, force: true }).catch(() => undefined);
      }
    }
  } finally {
    server.close();
  }
  await fs.writeFile(path.join(OUT, 'sizes.json'), JSON.stringify(rows, null, 1));
  const sum = (/** @type {82|77} */ q) => rows.reduce((n, r) => n + r.bytes[q], 0);
  console.log(`mean ${(sum(82) / rows.length / 1024).toFixed(1)} -> ${(sum(77) / rows.length / 1024).toFixed(1)} KiB (${((sum(77) / sum(82) - 1) * 100).toFixed(1)}%)`);
}

/** Wrong characters (edit distance) in `got` against `want`. @param {string} want @param {string} got */
function distance(want, got) {
  let row = Array.from({ length: got.length + 1 }, (_, i) => i);
  for (let i = 1; i <= want.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= got.length; j += 1) {
      next[j] = Math.min((row[j] ?? 0) + 1, (next[j - 1] ?? 0) + 1, (row[j - 1] ?? 0) + (want[i - 1] === got[j - 1] ? 0 : 1));
    }
    row = next;
  }
  return row[got.length] ?? 0;
}

async function score() {
  const truth = JSON.parse(await fs.readFile(path.join(OUT, 'truth.json'), 'utf8'));
  const readings = JSON.parse(await fs.readFile(path.join(OUT, 'readings.json'), 'utf8'));
  const total = { 82: [0, 0], 77: [0, 0] };
  let chars = 0;
  for (const [id, want] of Object.entries(/** @type {Record<string, string[]>} */ (truth))) {
    if (!readings[id]) continue;
    chars += want.join('').length;
    const out = [];
    for (const q of QUALITIES) {
      const d = want.map((w, i) => distance(w, readings[id][q][i] ?? ''));
      total[q][0] = (total[q][0] ?? 0) + d.reduce((a, b) => a + b, 0);
      total[q][1] = (total[q][1] ?? 0) + d.filter(Boolean).length;
      out.push(`${q}: ${d.reduce((a, b) => a + b, 0)} chars in ${d.filter(Boolean).length} strings`);
    }
    console.log(`${id}: ${out.join(' | ')}`);
    want.forEach((w, i) => {
      if (readings[id][82][i] !== readings[id][77][i]) console.log(`   differs: truth ${w}, 82 ${readings[id][82][i]}, 77 ${readings[id][77][i]}`);
    });
  }
  console.log(`total of ${chars} characters: 0.82 ${total[82].join(' chars / ')} strings; 0.77 ${total[77].join(' chars / ')} strings`);
}

await (process.argv.includes('--score') ? score() : make());
