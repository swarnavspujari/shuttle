// @ts-check
/**
 * The branded video player on the viewer page (screens.md 12.1): the markup the server renders
 * (controls with names and roles, no inline script or style, native controls kept as the
 * no-JavaScript fallback), the renamed buttons (Copy for AI, Download steps file), the brand mark
 * under the password card, and the pure helpers of player.js. The behaviour in a real browser is
 * in e2e/viewer-player.spec.js.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { makeEnv, call, readyVideo, createVideo, putFile, linkKey, unlock, cookieFrom } from './helpers.js';
import { ASSET_BASE } from '../src/viewer/layout.js';

const PATTERN = readFileSync(new URL('./fixtures/pattern.json', import.meta.url), 'utf8');

/** @param {any} env @param {{ captions?: boolean, pattern?: boolean, ai?: boolean, over?: any }} [o] */
async function video(env, o = {}) {
  const v = await readyVideo(env, o.over || {});
  if (o.captions !== false) await putFile(env, v.id, 'captions.vtt', 'WEBVTT\n', 'text/vtt');
  await putFile(env, v.id, 'transcript.json', JSON.stringify({ version: 1, language: 'en', durationMs: 177000, cues: [{ startMs: 0, endMs: 2000, text: 'Hello.' }] }), 'application/json');
  if (o.pattern !== false) {
    await putFile(env, v.id, 'pattern.json', PATTERN, 'application/json');
    await putFile(env, v.id, 'pattern.md', '# x', 'text/markdown');
  }
  if (o.ai !== false) await putFile(env, v.id, 'ai.md', '# Pattern: x', 'text/markdown');
  return v;
}

/** @param {any} env @param {string} slug */
const page = async (env, slug) => (await call(env, 'GET', `/v/${slug}`)).text();

/** The opening tag of the first element that has `attr`. @param {string} text @param {string} attr */
function tagWith(text, attr) {
  const m = new RegExp(`<[a-z]+\\b[^>]*\\s${attr}(?=[\\s=>])[^>]*>`, 'i').exec(text);
  assert.ok(m, `an element with ${attr}`);
  return m[0];
}

test('the player: custom controls with names and roles, one control each (play, seek, time, speed, captions, volume, full screen)', async () => {
  const { env } = makeEnv();
  const v = await video(env);
  const text = await page(env, v.slug);
  // Play / pause: a button whose name is "Play" (the script swaps it to "Pause").
  assert.match(tagWith(text, 'data-play'), /^<button [^>]*aria-label="Play"/);
  // Seek: a slider with a name and a spoken value.
  const seek = tagWith(text, 'data-scrub');
  assert.match(seek, /role="slider"/);
  assert.match(seek, /aria-label="Seek"/);
  assert.match(seek, /tabindex="0"/);
  assert.match(seek, /aria-valuemin="0"/);
  assert.match(seek, /aria-valuemax="177"/);
  assert.match(seek, /aria-valuenow="0"/);
  assert.match(seek, /aria-valuetext="0:00 of 2:57"/);
  // Played and buffered ranges on the scrub bar.
  assert.match(text, /data-buffered/);
  assert.match(text, /data-played/);
  // Time: "0:00 / 2:57".
  assert.match(text, /<span class="n-player-time"[^>]*data-time>0:00 \/ 2:57<\/span>/);
  // Speed: a menu with a name; the old loose "Speed" label under the video is gone.
  assert.match(tagWith(text, 'data-speed'), /^<select [^>]*aria-label="Speed"/);
  assert.ok(!text.includes('v-speed'), 'no separate Speed row under the player');
  assert.ok(!/<label[^>]*for="speed"/.test(text));
  assert.match(text, /<option value="0\.5">0\.5x<\/option>.*<option value="1" selected>1x<\/option>.*<option value="2">2x<\/option>/s);
  // Captions: a toggle with aria-pressed, because the video has a captions file.
  const cc = tagWith(text, 'data-captions-toggle');
  assert.match(cc, /^<button /);
  assert.match(cc, /aria-label="Captions"/);
  assert.match(cc, /aria-pressed="false"/);
  assert.match(text, /data-captions-box/);
  // Volume: a mute toggle and a level slider, both named.
  const mute = tagWith(text, 'data-mute');
  assert.match(mute, /^<button /);
  assert.match(mute, /aria-label="Mute"/);
  assert.match(mute, /aria-pressed="false"/);
  const vol = tagWith(text, 'data-volume');
  assert.match(vol, /^<input /);
  assert.match(vol, /type="range"/);
  assert.match(vol, /aria-label="Volume"/);
  // Full screen: a toggle.
  const fs = tagWith(text, 'data-fullscreen');
  assert.match(fs, /^<button /);
  assert.match(fs, /aria-label="Full screen"/);
  assert.match(fs, /aria-pressed="false"/);
  // The big play button before the first play has its own name.
  assert.match(tagWith(text, 'data-big'), /aria-label="Play video"/);
  // The controls group has a name too.
  assert.match(text, /role="group" aria-label="Video controls"/);
  // Every control sits inside the player box, after the video.
  const box = text.slice(text.indexOf('data-player'), text.indexOf('</section>', text.indexOf('data-player')));
  for (const hook of ['data-play', 'data-scrub', 'data-speed', 'data-captions-toggle', 'data-mute', 'data-volume', 'data-fullscreen']) {
    assert.ok(box.includes(hook), `${hook} is inside the player`);
  }
});

test('the player: the script-only controls start hidden and the native controls stay as the no-JavaScript fallback', async () => {
  const { env } = makeEnv();
  const v = await video(env);
  const text = await page(env, v.slug);
  assert.match(tagWith(text, 'data-video'), /^<video [^>]*\bcontrols\b/, 'without JavaScript the browser controls play the video');
  assert.match(tagWith(text, 'data-bar'), /\bdata-js\b[^>]*\bhidden\b|\bhidden\b[^>]*\bdata-js\b/, 'the custom bar is for JavaScript');
  assert.match(tagWith(text, 'data-big'), /\bhidden\b/);
  assert.match(tagWith(text, 'data-captions-box'), /\bhidden\b/);
});

test('the player: no captions file, no captions button; the video keeps its other controls', async () => {
  const { env } = makeEnv();
  const v = await video(env, { captions: false });
  const text = await page(env, v.slug);
  assert.ok(!text.includes('data-captions-toggle'));
  assert.ok(!text.includes('<track'));
  assert.ok(text.includes('data-fullscreen'));
});

test('the player under the strict CSP: no inline script, no style attribute, no event handler anywhere in the page', async () => {
  const { env } = makeEnv();
  const v = await video(env);
  const text = await page(env, v.slug);
  assert.equal([...text.matchAll(/<script/g)].length, 1, 'only the viewer module');
  assert.ok(!/<style/i.test(text), 'no style element');
  for (const tag of text.matchAll(/<([a-z][a-z0-9-]*)\b([^>]*)>/gi)) {
    assert.doesNotMatch(tag[2], /(^|\s)style\s*=/i, `${tag[1]} has a style attribute`);
    assert.doesNotMatch(tag[2], /(^|\s)on[a-z]+\s*=/i, `${tag[1]} has an event handler`);
    assert.doesNotMatch(tag[2], /javascript:/i, `${tag[1]} has a javascript: URL`);
  }
});

test('Copy for AI is the main button, with its text link when JavaScript is off; no "Open for programs"', async () => {
  const { env } = makeEnv();
  const v = await video(env);
  const text = await page(env, v.slug);
  const buttons = [...text.matchAll(/<button class="([^"]*)" type="button" data-copy-ai[^>]*>/g)];
  assert.equal(buttons.length, 2, 'the header and the Steps tab');
  for (const b of buttons) assert.match(b[1], /\bn-btn-primary\b/, 'Copy for AI is the primary button');
  assert.ok(text.includes(`href="/v/${v.slug}/ai.md" data-nojs`), 'the text link for no JavaScript');
  assert.match(text, /<a class="n-btn n-btn-primary" href="\/v\/[^"]+\/ai\.md" data-nojs>/);
  assert.ok(!/programs/i.test(text), 'no "for programs" anywhere');
});

test('"Download steps file" is a plain download of the steps (pattern.json), a secondary button', async () => {
  const { env } = makeEnv();
  const v = await video(env);
  const text = await page(env, v.slug);
  const m = /<a class="([^"]*)" href="\/v\/[^"]+\/pattern\.json"([^>]*)>(.*?)<\/a>/s.exec(text);
  assert.ok(m, 'a link to pattern.json');
  assert.match(m[1], /^n-btn( n-btn-sm)?$/, 'secondary, not primary');
  assert.match(m[2], /\bdownload="[^"]+\.json"/, 'the browser saves it as a file');
  assert.match(m[3], /<span>Download steps file<\/span>/);
  assert.match(m[3], /n-i-download/);
  assert.ok(!text.includes('Open for programs'));
  assert.ok(text.includes('<span>Open as text</span>'), 'the readable text stays');
});

test('"Download steps file" works on a steps-only page, and is left out with no steps file', async () => {
  const { env } = makeEnv();
  const a = await createVideo(env, { kind: 'steps', media: null, title: 'Steps only' });
  await putFile(env, a.video.id, 'pattern.json', PATTERN, 'application/json');
  await putFile(env, a.video.id, 'ai.md', '# x', 'text/markdown');
  const text = await page(env, a.video.slug);
  assert.match(text, /<span>Download steps file<\/span>/);
  assert.match(text, /n-btn-primary[^>]*data-copy-ai/);
  const b = await video(env, { pattern: false });
  assert.ok(!(await page(env, b.slug)).includes('Download steps file'));
});

test('the steps file link keeps working on a password-protected link: same address, same cookie', async () => {
  const { env } = makeEnv();
  const k = linkKey('k7m2x9qp4tfa');
  const v = await video(env, { over: { link: { password: k } } });
  // Locked: the page and the file both answer the gate, never the steps.
  assert.equal((await call(env, 'GET', `/v/${v.slug}/pattern.json`)).status, 401);
  const u = await unlock(env, v.slug, k.key);
  const cookie = cookieFrom(u);
  assert.ok(cookie);
  const html = await (await call(env, 'GET', `/v/${v.slug}`, { headers: { Cookie: cookie } })).text();
  assert.match(html, /href="\/v\/[^"]+\/pattern\.json"[^>]*download=/);
  const res = await call(env, 'GET', `/v/${v.slug}/pattern.json`, { headers: { Cookie: cookie } });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('Content-Type') || '', /application\/json/);
  const ai = await call(env, 'GET', `/v/${v.slug}/ai.md`, { headers: { Cookie: cookie } });
  assert.equal(ai.status, 200);
});

test('the brand mark under the password card and the state pages is the logo image, not a mask that renders broken', async () => {
  const { env } = makeEnv();
  const k = linkKey('k7m2x9qp4tfa');
  const v = await video(env, { over: { link: { password: k } } });
  const gate = await (await call(env, 'GET', `/v/${v.slug}`)).text();
  const state = await (await call(env, 'GET', '/v/' + 'Z'.repeat(22))).text();
  for (const text of [gate, state]) {
    assert.ok(!text.includes('v-i-glyph'), 'no glyph mask');
    assert.match(text, new RegExp(`<img class="v-state-mark" src="${ASSET_BASE}/icons/logo-32\\.svg" alt="Shuttle" width="\\d+" height="\\d+">`));
  }
});

test('player.js is served as a viewer asset and the viewer module loads it', async () => {
  const { env } = makeEnv();
  const res = await call(env, 'GET', `${ASSET_BASE}/player.js`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('Content-Type'), 'text/javascript; charset=utf-8');
  const viewer = readFileSync(new URL('../public/assets/v1/viewer.js', import.meta.url), 'utf8');
  assert.match(viewer, /from '\.\/player\.js'/);
});

// ---------------------------------------------------------------------------------------------
// player.js pure helpers

test('player helpers: time text, spoken value, speed steps, buffered end, seek clamp', async () => {
  const p = await import('../public/assets/v1/player.js');
  assert.equal(p.clock(0), '0:00');
  assert.equal(p.clock(7.9), '0:07');
  assert.equal(p.clock(177), '2:57');
  assert.equal(p.clock(3723), '1:02:03');
  assert.equal(p.clock(NaN), '0:00');
  assert.equal(p.clock(Infinity), '0:00');
  assert.equal(p.valueText(7, 16), '0:07 of 0:16');
  assert.equal(p.valueText(0, 0), '0:00');
  assert.deepEqual(p.SPEEDS, [0.5, 1, 1.25, 1.5, 2]);
  assert.equal(p.nextSpeed(1, 1), 1.25);
  assert.equal(p.nextSpeed(1, -1), 0.5);
  assert.equal(p.nextSpeed(2, 1), 2, 'stops at the top');
  assert.equal(p.nextSpeed(0.5, -1), 0.5, 'stops at the bottom');
  assert.equal(p.nextSpeed(1.1, 1), 1.25, 'an in-between value moves to the next step');
  assert.equal(p.nextSpeed(1.1, -1), 1);
  assert.equal(p.seekTo(3, 5, 16), 8);
  assert.equal(p.seekTo(3, -5, 16), 0);
  assert.equal(p.seekTo(14, 5, 16), 16);
  assert.equal(p.seekTo(3, 5, NaN), 8, 'unknown length: no upper clamp');
  const ranges = (/** @type {number[][]} */ list) => ({ length: list.length, start: (/** @type {number} */ i) => list[i][0], end: (/** @type {number} */ i) => list[i][1] });
  assert.equal(p.bufferedEnd(ranges([[0, 4], [10, 12]]), 2), 4);
  assert.equal(p.bufferedEnd(ranges([[0, 4], [10, 12]]), 11), 12);
  assert.equal(p.bufferedEnd(ranges([[0, 4]]), 6), 0, 'nothing buffered at this position');
  assert.equal(p.bufferedEnd(ranges([]), 0), 0);
});

test('player helpers: which key does what (only unmodified keys; typing and buttons are left alone)', async () => {
  const p = await import('../public/assets/v1/player.js');
  const k = (/** @type {string} */ key, /** @type {Record<string, any>} */ o = {}) => p.keyAction({ key, ctrlKey: false, metaKey: false, altKey: false, ...o });
  assert.equal(k(' '), 'toggle');
  assert.equal(k('k'), 'toggle');
  assert.equal(k('K'), 'toggle');
  assert.equal(k('ArrowLeft'), 'back');
  assert.equal(k('ArrowRight'), 'forward');
  assert.equal(k('j'), 'back');
  assert.equal(k('l'), 'forward');
  assert.equal(k('f'), 'fullscreen');
  assert.equal(k('m'), 'mute');
  assert.equal(k('c'), 'captions');
  assert.equal(k('<'), 'slower');
  assert.equal(k('>'), 'faster');
  assert.equal(k('a'), null);
  assert.equal(k('k', { ctrlKey: true }), null);
  assert.equal(k('ArrowRight', { metaKey: true }), null);
  assert.equal(k('f', { altKey: true }), null);
});

test('the steps file is saved under a plain name made from the title', async () => {
  const { stepsFileName } = await import('../src/viewer/page.js');
  assert.equal(stepsFileName('Update the default card in Acme Admin'), 'Update-the-default-card-in-Acme-Admin-steps.json');
  assert.equal(stepsFileName('Café menu: "new" prices!'), 'Cafe-menu-new-prices-steps.json');
  assert.equal(stepsFileName('<script>alert(1)</script>'), 'script-alert-1-script-steps.json');
  assert.equal(stepsFileName('../../etc/passwd'), 'etc-passwd-steps.json');
  assert.equal(stepsFileName('日本語'), 'shuttle-steps.json', 'nothing usable: a fixed name');
  assert.equal(stepsFileName(''), 'shuttle-steps.json');
  assert.ok(stepsFileName('x'.repeat(300)).length <= 60 + '-steps.json'.length);
  assert.match(stepsFileName('Any title at all 123'), /^[A-Za-z0-9-]+-steps\.json$/);
});
