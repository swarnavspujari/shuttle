// @ts-check
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { makeEnv, call, readyVideo, createVideo, putFile, webp } from './helpers.js';
import { VIEWER_CSP } from '../src/headers.js';
import { ASSET_BASE } from '../src/viewer/layout.js';

const PATTERN = readFileSync(new URL('./fixtures/pattern.json', import.meta.url), 'utf8');
const XSS = '<img src=x onerror=alert(1)>';
const XSS2 = `"><script>alert('t')</script>`;

/** A ready video with transcript, captions, pattern and AI text. @param {any} env @param {any} [o] */
async function richVideo(env, o = {}) {
  const v = await readyVideo(env, o.over || {});
  const transcript = {
    version: 1, language: 'en', durationMs: 177000,
    cues: o.cues || [
      { startMs: 0, endMs: 6000, text: "So today I'm going to show you how to make a bucket." },
      { startMs: 7000, endMs: 12000, text: 'First, open the R2 page.' },
    ],
  };
  await putFile(env, v.id, 'transcript.json', JSON.stringify(transcript), 'application/json');
  await putFile(env, v.id, 'captions.vtt', 'WEBVTT\n', 'text/vtt');
  await putFile(env, v.id, 'pattern.json', o.pattern || PATTERN, 'application/json');
  await putFile(env, v.id, 'pattern.md', '# x', 'text/markdown');
  await putFile(env, v.id, 'ai.md', '# Pattern: x', 'text/markdown');
  await putFile(env, v.id, 'poster.webp', webp(), 'image/webp');
  for (let i = 1; i <= 6; i++) await putFile(env, v.id, `steps/step-0${i}.webp`, webp(), 'image/webp');
  return v;
}

test('S-17 AC1: 200 text/html; the exact viewer CSP; the title escaped', async () => {
  const { env } = makeEnv();
  const v = await richVideo(env, { over: { title: '<script>alert(1)</script> & co' } });
  const res = await call(env, 'GET', `/v/${v.slug}`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('Content-Type'), 'text/html; charset=utf-8');
  assert.equal(res.headers.get('Content-Security-Policy'), VIEWER_CSP);
  assert.equal(VIEWER_CSP,
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; media-src 'self'; connect-src 'self'; " +
    "form-action 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; manifest-src 'none'; " +
    "require-trusted-types-for 'script'; trusted-types 'none'");
  const text = await res.text();
  assert.match(text, /<title>&lt;script&gt;alert\(1\)&lt;\/script&gt; &amp; co<\/title>/);
  assert.match(text, /<h1 class="n-title v-title">&lt;script&gt;alert\(1\)&lt;\/script&gt; &amp; co<\/h1>/);
  assert.ok(!text.includes('<script>alert'));
});

test('viewer page content: meta line, player, captions track, tabs, steps, Copy for AI, footer', async () => {
  const { env } = makeEnv();
  const v = await richVideo(env);
  const text = await (await call(env, 'GET', `/v/${v.slug}`)).text();
  const created = new Date(v.video.createdAt);
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const date = `${created.getUTCDate()} ${months[created.getUTCMonth()]} ${created.getUTCFullYear()}`;
  assert.ok(text.includes(`<p class="v-meta n-muted">${date} · 2:57 · 6 steps</p>`));
  assert.ok(text.includes(`<video controls preload="metadata" playsinline src="/v/${v.slug}/media" poster="/v/${v.slug}/poster.webp" data-video>`));
  assert.ok(text.includes(`<track kind="captions" srclang="en" label="Captions" src="/v/${v.slug}/captions.vtt">`));
  assert.match(text, /<option value="1.5">1.5x<\/option>/);
  assert.match(text, /role="tab"[^>]*>Transcript<\/button>.*role="tab"[^>]*>Steps <span class="n-pill">6<\/span>/s);
  assert.match(text, /<span class="n-tline-time">0:07<\/span><span class="n-tline-text">First, open the R2 page\.<\/span>/);
  assert.match(text, /<p class="n-step-title">Click the &quot;Create bucket&quot; button\.<\/p>/);
  assert.ok(text.includes(`<img src="/v/${v.slug}/steps/step-05.webp" alt="Click the &quot;Create bucket&quot; button." width="1440" height="900" loading="lazy" decoding="async">`), 'size from pattern.viewport');
  assert.match(text, /<span class="n-muted">Page: <\/span><span class="n-mono">https:\/\/dash\.cloudflare\.com\/login<\/span>/);
  assert.match(text, /data-ms="24400" aria-label="Play from 0:24">0:24<\/button>/);
  assert.ok(text.includes(`<a class="n-btn n-btn-primary" href="/v/${v.slug}/ai.md" data-nojs>`), 'no-JS link to the AI text');
  assert.match(text, /<span>Open text for AI<\/span>/);
  assert.match(text, /<span>Copy for AI<\/span>/);
  assert.ok(text.includes(`<a class="n-btn n-btn-sm" href="/v/${v.slug}/pattern.md"><span class="n-icon n-i-external" aria-hidden="true"></span><span>Open as text</span>`));
  assert.match(text, new RegExp(`<a class="n-btn n-btn-sm" href="/v/${v.slug}/pattern\\.json" download="[^"]+"><span class="n-icon n-i-download" aria-hidden="true"></span><span>Download steps file</span>`));
  assert.equal([...text.matchAll(/data-copy-ai/g)].length, 2, 'Copy for AI in the header and on the Steps tab');
  assert.match(text, /<footer class="v-foot n-caption n-muted">Shared with Shuttle<span class="v-print-only v-foot-link"> · [^<]*\/v\/[A-Za-z0-9_-]{22}<\/span><\/footer>/);
  assert.ok(!text.includes('/download'), 'no Download unless allowed');
  assert.match(text, /<meta name="robots" content="noindex, nofollow">/);
  // Page addresses are text, never links (T-06); the start address in the summary is the one link out.
  const out = [...text.matchAll(/<a [^>]*href="(https?:[^"]*)"[^>]*>/g)];
  assert.deepEqual(out.map((m) => m[1]), ['https://dash.cloudflare.com/login']);
  assert.ok(out[0][0].includes('rel="noopener noreferrer"'));
  // Only same-origin resources (no third-party requests).
  for (const m of text.matchAll(/(?:src|href)="([^"]+)"/g)) assert.ok(m[1].startsWith('/') || m[1] === out[0][1], m[1]);
});

test('T-01 the viewer HTML contains no video id (only the slug)', async () => {
  const { env } = makeEnv();
  const v = await richVideo(env);
  const text = await (await call(env, 'GET', `/v/${v.slug}`)).text();
  assert.ok(!text.includes(v.id));
  assert.doesNotMatch(text, /\bv_[A-Za-z0-9_-]{22}\b/);
});

test('S-17 AC7: transcript lines, step text, page addresses and screenshots with markup render as text', async () => {
  const { env } = makeEnv();
  const pattern = JSON.parse(PATTERN);
  pattern.steps[0].instruction = `Type ${XSS} in "Email".`;
  pattern.steps[1].page.url = `javascript:alert(1)//${XSS2}`;
  pattern.steps[2].screenshot = null;
  pattern.steps[3].instruction = '‮evil‬ hidden';
  const v = await richVideo(env, {
    pattern: JSON.stringify(pattern),
    cues: [{ startMs: 1000, endMs: 2000, text: XSS }, { startMs: 3000, endMs: 4000, text: XSS2 }],
    over: { title: XSS2 },
  });
  const text = await (await call(env, 'GET', `/v/${v.slug}`)).text();
  assert.ok(!text.includes('<img src=x'));
  assert.ok(!text.includes("<script>alert('t')"));
  assert.ok(text.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(text.includes('&quot;&gt;&lt;script&gt;alert(&#39;t&#39;)&lt;/script&gt;'));
  assert.ok(!text.includes('href="javascript:'));
  assert.ok(text.includes('<span class="n-mono">javascript:alert(1)//&quot;&gt;&lt;script&gt;'));
  assert.ok(!text.includes('‮'), 'bidi controls stripped');
  // Exactly one script element: the static viewer.js.
  assert.equal([...text.matchAll(/<script/g)].length, 1);
  assert.ok(text.includes(`<script type="module" src="${ASSET_BASE}/viewer.js"></script>`));
  assert.match(ASSET_BASE, /^\/assets\/[0-9a-f]{12}$/);
  // No event-handler attributes in any real tag (escaped text inside attribute values is fine).
  for (const tag of text.matchAll(/<([a-z][a-z0-9-]*)((?:\s+[^\s=>"']+(?:=(?:"[^"]*"|'[^']*'|[^\s>"']+))?)*)\s*\/?>/gi)) {
    for (const attr of tag[2].matchAll(/\s+([^\s=>"']+)(?:=(?:"[^"]*"|'[^']*'|[^\s>"']+))?/g)) {
      assert.doesNotMatch(attr[1], /^on/i, `${tag[1]} has ${attr[1]}`);
    }
  }
});

test('a screenshot named in pattern.json but not sent is left out (no broken image)', async () => {
  const { env } = makeEnv();
  const v = await readyVideo(env);
  await putFile(env, v.id, 'pattern.json', PATTERN, 'application/json');
  await putFile(env, v.id, 'steps/step-02.webp', webp(), 'image/webp');
  const text = await (await call(env, 'GET', `/v/${v.slug}`)).text();
  assert.deepEqual([...text.matchAll(/<img src="[^"]*\/(steps\/step-\d+\.webp)"/g)].map((m) => m[1]), ['steps/step-02.webp']);
  // Said plainly where a picture is missing.
  const steps = text.slice(text.indexOf('data-steps'), text.indexOf('</ol>', text.indexOf('data-steps')));
  const items = steps.split('<li class="n-step"').slice(1);
  assert.ok(items.length >= 2);
  for (const item of items) assert.equal(item.includes('No picture'), !item.includes('<img '));
});

test('tabs: Steps first when the video has steps and no transcript; transcript states', async () => {
  const { env } = makeEnv();
  const v = await readyVideo(env);
  await putFile(env, v.id, 'pattern.json', PATTERN, 'application/json');
  let text = await (await call(env, 'GET', `/v/${v.slug}`)).text();
  assert.match(text, /data-first="steps"/);
  assert.ok(text.indexOf('id="tab-steps"') < text.indexOf('id="tab-transcript"'));
  assert.match(text, /The transcript isn(?:'|&#39;)t ready yet\./);
  await putFile(env, v.id, 'transcript.json', JSON.stringify({ version: 1, language: 'en', durationMs: 1, cues: [] }), 'application/json');
  text = await (await call(env, 'GET', `/v/${v.slug}`)).text();
  assert.match(text, /No speech found in this video\./);
  assert.match(text, /data-first="transcript"/);
});

test('S-17 download allowed: Download button and /download attachment; not allowed: no button and 404', async () => {
  const { env } = makeEnv();
  const v = await readyVideo(env, { link: { allowDownload: true } });
  const text = await (await call(env, 'GET', `/v/${v.slug}`)).text();
  assert.ok(text.includes(`<a class="n-btn" href="/v/${v.slug}/download"><span class="n-icon n-i-download" aria-hidden="true"></span><span>Download</span></a>`));
  const dl = await call(env, 'GET', `/v/${v.slug}/download`);
  assert.equal(dl.status, 200);
  assert.equal(dl.headers.get('Content-Disposition'), `attachment; filename="Create an R2 bucket.mp4"; filename*=UTF-8''Create%20an%20R2%20bucket.mp4`);
  assert.equal(dl.headers.get('Cache-Control'), 'private, no-store');
  assert.deepEqual(new Uint8Array(await dl.arrayBuffer()), v.data);
  await call(env, 'PATCH', `/api/videos/${v.id}`, { json: { allowDownload: false } });
  assert.equal((await call(env, 'GET', `/v/${v.slug}/download`)).status, 404);
  assert.ok(!(await (await call(env, 'GET', `/v/${v.slug}`)).text()).includes('/download'));
});

test('S-17 AC5: expired, revoked, unknown pages: 410 / 410 / 404 with the right words and never the title', async () => {
  const { env } = makeEnv();
  const title = 'Secret board deck walkthrough';
  const a = await readyVideo(env, { title });
  const b = await readyVideo(env, { title });
  env.DB.run('UPDATE videos SET expires_at = ? WHERE id = ?', Date.UTC(2026, 0, 2, 10), a.id);
  await call(env, 'POST', `/api/videos/${b.id}/revoke`);
  const expired = await call(env, 'GET', `/v/${a.slug}`);
  assert.equal(expired.status, 410);
  const et = await expired.text();
  assert.match(et, /<h1 class="n-subtitle">This link has stopped working<\/h1>/);
  assert.match(et, /It was set to stop working on 2 Jan 2026\. Ask the person who sent it for a new link\./);
  const revoked = await call(env, 'GET', `/v/${b.slug}`);
  assert.equal(revoked.status, 410);
  const rt = await revoked.text();
  assert.match(rt, /This link was turned off/);
  assert.match(rt, /The person who shared it turned it off\. Ask them for a new link\./);
  const unknown = await call(env, 'GET', `/v/${'Z'.repeat(22)}`);
  assert.equal(unknown.status, 404);
  const ut = await unknown.text();
  assert.match(ut, /Check that you copied all of it\. If it still doesn&#39;t work, ask the person who sent it\./);
  for (const t of [et, rt, ut]) {
    assert.ok(!t.includes(title));
    assert.ok(!t.includes('<a '), 'state pages have no links');
  }
});

test('steps-only page: header with "{date} · {n} steps", no player, steps list', async () => {
  const { env } = makeEnv();
  const { video } = await createVideo(env, { kind: 'steps', media: null, title: 'Steps only' });
  await putFile(env, video.id, 'pattern.json', PATTERN, 'application/json');
  const text = await (await call(env, 'GET', `/v/${video.slug}`)).text();
  assert.match(text, /<p class="v-meta n-muted">\d{1,2} [A-Z][a-z]{2} \d{4} · 6 steps<\/p>/);
  assert.ok(!text.includes('<video'));
  assert.match(text, /class="v-main v-main-steps"/);
  assert.equal([...text.matchAll(/<li class="n-step"/g)].length, 6);
  assert.ok(!text.includes('v-step-time'), 'no seek buttons without a video');
  assert.equal([...text.matchAll(/data-copy-ai/g)].length, 0, 'no ai.md sent: no Copy for AI');
});

test('almost ready page: JS refresh every 15 s, no meta refresh', async () => {
  const { env } = makeEnv();
  const { video } = await createVideo(env);
  const text = await (await call(env, 'GET', `/v/${video.slug}`)).text();
  assert.match(text, /data-refresh-ms="15000"/);
  assert.doesNotMatch(text, /http-equiv/i);
  assert.match(text, /This page will refresh by itself\./);
  assert.match(text, /Try again in a minute\./);
});

test('GET / and anything else → 404 page "This link doesn\'t work"; robots.txt disallows all', async () => {
  const { env } = makeEnv();
  for (const path of ['/', '/index.html', '/v', '/admin']) {
    const res = await call(env, 'GET', path);
    assert.equal(res.status, 404, path);
    assert.match(await res.text(), /This link doesn&#39;t work/);
  }
  const robots = await call(env, 'GET', '/robots.txt');
  assert.equal(await robots.text(), 'User-agent: *\nDisallow: /\n');
});

test('server error page: 500 "This video can\'t be shown right now", nothing leaked', async () => {
  const { env } = makeEnv();
  const v = await readyVideo(env);
  const orig = env.DB.prepare.bind(env.DB);
  env.DB.prepare = (/** @type {string} */ sql) => {
    if (sql.includes('FROM files')) throw new Error('D1 exploded with secret shk_abcdefghijklmnopqrstuvwxyz');
    return orig(sql);
  };
  const errors = [];
  const origErr = console.error;
  console.error = (...a) => errors.push(a.join(' '));
  try {
    const res = await call(env, 'GET', `/v/${v.slug}`);
    assert.equal(res.status, 500);
    const t = await res.text();
    assert.match(t, /This video can&#39;t be shown right now/);
    assert.ok(!t.includes('D1 exploded'));
  } finally {
    console.error = origErr;
  }
  assert.equal(errors.length, 1);
  assert.ok(!errors[0].includes('shk_abcdefghijklmnopqrstuvwxyz'));
});
