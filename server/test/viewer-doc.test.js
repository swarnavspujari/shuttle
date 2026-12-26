// @ts-check
/**
 * The share page as a document (0.3): sections, notes, what was said, chapters, a link whose video
 * was removed, a transcript with no video, and the printout's rules. The printout in a browser is
 * e2e/viewer-print.spec.js.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { makeEnv, call, readyVideo, createVideo, putFile, webp } from './helpers.js';
import { chaptersFrom, chaptersVtt, vttTime } from '../src/viewer/chapters.js';
import { stepsFromPattern, windowText } from '../src/viewer/page.js';
import { startAddress, summaryFrom, summaryHtml } from '../src/viewer/summary.js';

const PATTERN = JSON.parse(readFileSync(new URL('./fixtures/pattern.json', import.meta.url), 'utf8'));
const XSS = '<script>alert(1)</script>';

/**
 * A pattern from the fixture with `edit` applied to its steps.
 * @param {(steps: any[]) => void} edit
 */
function pattern(edit) {
  const p = structuredClone(PATTERN);
  edit(p.steps);
  return JSON.stringify(p);
}

/** @param {any} env @param {string} id @param {string} json */
async function sendPattern(env, id, json) {
  const res = await putFile(env, id, 'pattern.json', json, 'application/json');
  assert.equal(res.status, 200, await res.clone().text());
  for (let i = 1; i <= 6; i++) await putFile(env, id, `steps/step-0${i}.webp`, webp(), 'image/webp');
}

/** The sectioned pattern: sections at steps 1 and 4, a note and what was said on step 2. */
const SECTIONED = () =>
  pattern((steps) => {
    steps[0].section = 'Sign in';
    steps[1].note = 'Use the shared account.\nNot your own.';
    steps[1].said = 'Here I just log in.';
    steps[3].section = 'Create the bucket';
  });

/** The steps list of a page (the first list). @param {string} text */
const stepsList = (text) => text.slice(text.indexOf('data-steps'), text.indexOf('</ol>', text.indexOf('data-steps')));
/** Everything in the Steps panel, all its lists. @param {string} text */
const stepsArea = (text) => text.slice(text.indexOf('id="panel-steps"'), text.indexOf('</section>', text.indexOf('id="panel-steps"')));

// --- Viewer step list ---------------------------------------------------------------------------

test('an old Pattern (no section, note or said) renders as before: no new step markup, no chapters', async () => {
  const { env } = makeEnv();
  const v = await readyVideo(env);
  await sendPattern(env, v.id, JSON.stringify(PATTERN));
  const text = await (await call(env, 'GET', `/v/${v.slug}`)).text();
  const list = stepsList(text);
  assert.equal([...list.matchAll(/<li class="n-step"/g)].length, 6);
  assert.ok(!/v-section|v-step-note|v-step-said/.test(list));
  assert.ok(!text.includes('v-chapters'));
  assert.ok(!text.includes('kind="chapters"'));
  // The picture is straight after the instruction, with no blank gap lines added by the new parts.
  assert.match(list, /<p class="n-step-title">[^<]*<\/p>\n {10}<a class="n-step-shot v-shot"/);
  assert.equal((await call(env, 'GET', `/v/${v.slug}/chapters.vtt`)).status, 404);
});

test('section heading before its step, note callout, "Said:" line; numbering stays continuous', async () => {
  const { env } = makeEnv();
  const v = await readyVideo(env);
  await sendPattern(env, v.id, SECTIONED());
  const text = await (await call(env, 'GET', `/v/${v.slug}`)).text();
  const list = stepsArea(text);
  // A heading is never a list item: each run of steps is its own list that continues the numbering.
  assert.match(list, /<h3 class="v-section-title" id="section-1">Sign in<\/h3><ol class="n-steps v-steps" data-steps><li class="n-step" id="step-1"/);
  assert.match(list, /<h3 class="v-section-title" id="section-4">Create the bucket<\/h3><ol class="n-steps v-steps v-steps-cont" start="4" data-steps><li class="n-step" id="step-4"/);
  assert.equal([...list.matchAll(/<h3 /g)].length, 2);
  assert.equal([...list.matchAll(/<ol /g)].length, 2);
  assert.equal([...list.matchAll(/<li /g)].length, 6, 'every list item is a step');
  assert.equal([...list.matchAll(/<li class="n-step"/g)].length, 6);
  assert.ok(list.includes('<p class="v-step-note" role="note"><span class="v-note-label">Note: </span>Use the shared account.\nNot your own.</p>'));
  assert.ok(list.includes('<p class="v-step-said"><span class="v-said-label">Said: </span>Here I just log in.</p>'));
  // Order inside the step: instruction, picture, note, said, page address.
  const step2 = list.slice(list.indexOf('id="step-2"'), list.indexOf('id="step-3"'));
  const order = ['n-step-title', 'n-step-shot', 'v-step-note', 'v-step-said', 'v-step-page'].map((c) => step2.indexOf(c));
  assert.deepEqual([...order].sort((a, b) => a - b), order);
  assert.ok(order.every((i) => i > 0));
  // Headings go h1 > h2 > h3, never skipping a level.
  const levels = [...text.matchAll(/<h([1-6])[ >]/g)].map((m) => Number(m[1]));
  for (let i = 1; i < levels.length; i++) assert.ok(levels[i] <= levels[i - 1] + 1, `h${levels[i - 1]} then h${levels[i]}`);
  assert.equal(levels[0], 1);
});

test('section, note and said are escaped like every other recorded text (a <script> shows as text)', async () => {
  const { env } = makeEnv();
  const v = await readyVideo(env);
  await sendPattern(env, v.id, pattern((steps) => {
    steps[0].section = XSS;
    steps[0].note = XSS;
    steps[0].said = `x ${XSS} ‮y`;
  }));
  const text = await (await call(env, 'GET', `/v/${v.slug}`)).text();
  assert.ok(!text.includes('<script>alert'));
  assert.equal([...text.matchAll(/<script/g)].length, 1, 'only viewer.js');
  assert.equal([...text.matchAll(/&lt;script&gt;alert\(1\)&lt;\/script&gt;/g)].length, 3 + 1, 'heading, note, said, and the chapter row');
  assert.ok(!text.includes('‮'));
});

test('long or non-string section, note and said are cut or ignored', () => {
  const steps = stepsFromPattern({
    steps: [
      { instruction: 'a', section: 'x'.repeat(200), note: 'n'.repeat(900), said: 5 },
      { instruction: 'b', section: '   ', note: '', said: null },
      { instruction: 'c', section: 'two\nlines  here' },
    ],
  });
  assert.equal(steps[0].section?.length, 80);
  assert.equal(steps[0].note?.length, 500);
  assert.equal(steps[0].said, null);
  assert.deepEqual([steps[1].section, steps[1].note, steps[1].said], [null, null, null]);
  assert.equal(steps[2].section, 'two lines here');
});

// --- Chapters -----------------------------------------------------------------------------------

test('chapters: the list under the player, the track, and chapters.vtt from pattern.json', async () => {
  const { env } = makeEnv();
  const v = await readyVideo(env);
  await sendPattern(env, v.id, SECTIONED());
  const text = await (await call(env, 'GET', `/v/${v.slug}`)).text();
  assert.ok(text.includes(`<track kind="chapters" srclang="en" label="Chapters" src="/v/${v.slug}/chapters.vtt">`));
  assert.match(text, /<nav class="v-chapters" aria-labelledby="h-chapters">\s*<h2 class="n-strong v-chapters-title" id="h-chapters">Chapters<\/h2>/);
  assert.match(text, /<a class="n-tline v-chapter" href="#section-1" data-chapter data-ms="2120"><span class="n-tline-time">0:02<\/span><span class="n-tline-text">Sign in<\/span><\/a>/);
  assert.match(text, /<a class="n-tline v-chapter" href="#section-4" data-chapter data-ms="14950">/);

  const res = await call(env, 'GET', `/v/${v.slug}/chapters.vtt`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('Content-Type'), 'text/vtt; charset=utf-8');
  assert.equal(res.headers.get('Content-Disposition'), 'inline');
  assert.equal(res.headers.get('Cache-Control'), 'private, no-store');
  assert.equal(res.headers.get('Content-Security-Policy'), "default-src 'none'; sandbox");
  assert.equal(res.headers.get('X-Content-Type-Options'), 'nosniff');
  const body = await res.text();
  assert.equal(res.headers.get('Content-Length'), String(Buffer.byteLength(body)));
  assert.equal(body, 'WEBVTT\n\n1\n00:00:02.120 --> 00:00:14.950\nSign in\n\n2\n00:00:14.950 --> 00:02:57.000\nCreate the bucket\n');
});

test('chapters.vtt: a section in the first second starts at 0; escaped; order by time; the same instant keeps one', () => {
  const steps = [
    { index: 1, section: 'A & <B>', videoMs: 400 },
    { index: 2, section: 'Same start', videoMs: 900 },
    { index: 3, section: null, videoMs: 5000 },
    { index: 4, section: 'Late', videoMs: null },
    { index: 5, section: 'Third', videoMs: 61000 },
  ];
  const ch = chaptersFrom(steps, 90000);
  assert.deepEqual(ch.map((c) => [c.title, c.startMs, c.endMs]), [['A & <B>', 0, 60000], ['Third', 60000, 90000]]);
  assert.equal(chaptersVtt(ch), 'WEBVTT\n\n1\n00:00:00.000 --> 00:01:00.000\nA &amp; &lt;B&gt;\n\n2\n00:01:00.000 --> 00:01:30.000\nThird\n');
  // Video shorter than the last start: the cue still ends after it starts.
  // A trimmed video: a section that starts at or after the end is left out; with no known duration it stays.
  assert.deepEqual(chaptersFrom([{ index: 1, section: 'x', videoMs: 8000 }, { index: 2, section: 'y', videoMs: 4000 }], 5000).map((c) => [c.title, c.startMs, c.endMs]), [['y', 3000, 5000]]);
  assert.deepEqual(chaptersFrom([{ index: 1, section: 'x', videoMs: 6000 }], 5000), [], 'starts at 5000, the end');
  assert.deepEqual(chaptersFrom([{ index: 1, section: 'x', videoMs: 8000 }], 0).map((c) => [c.startMs, c.endMs]), [[7000, 8000]]);
  assert.equal(vttTime(3723004), '01:02:03.004');
  assert.deepEqual(chaptersFrom([{ index: 1, section: null, videoMs: 5 }], 10), []);
});

test('chapters.vtt: 404 with no sections, no pattern or a steps-only link; the same gate as the other files', async () => {
  const { env } = makeEnv();
  const plain = await readyVideo(env);
  assert.equal((await call(env, 'GET', `/v/${plain.slug}/chapters.vtt`)).status, 404, 'no pattern.json');
  await sendPattern(env, plain.id, JSON.stringify(PATTERN));
  assert.equal((await call(env, 'GET', `/v/${plain.slug}/chapters.vtt`)).status, 404, 'no section');
  assert.ok(!(await (await call(env, 'GET', `/v/${plain.slug}`)).text()).includes('chapters'));

  const { video } = await createVideo(env, { kind: 'steps', media: null, title: 'Steps' });
  await sendPattern(env, video.id, SECTIONED());
  assert.equal((await call(env, 'GET', `/v/${video.slug}/chapters.vtt`)).status, 404, 'steps-only has no video to chapter');
  assert.ok(!(await (await call(env, 'GET', `/v/${video.slug}`)).text()).includes('v-chapters'));

  // A password, a revoked link and a bad slug answer as for captions.vtt.
  const locked = await readyVideo(env, { link: { password: { salt: 'AAAAAAAAAAAAAAAAAAAAAA', iterations: 600000, key: 'k'.repeat(43) } } });
  await sendPattern(env, locked.id, SECTIONED());
  assert.equal((await call(env, 'GET', `/v/${locked.slug}/chapters.vtt`)).status, 401);
  assert.equal((await call(env, 'GET', `/v/${locked.slug}/captions.vtt`)).status, 401);
  const gone = await readyVideo(env);
  await sendPattern(env, gone.id, SECTIONED());
  await call(env, 'POST', `/api/videos/${gone.id}/revoke`);
  assert.equal((await call(env, 'GET', `/v/${gone.slug}/chapters.vtt`)).status, 410);
  assert.equal((await call(env, 'GET', '/v/short/chapters.vtt')).status, 404);
  assert.equal((await call(env, 'POST', `/v/${plain.slug}/chapters.vtt`)).status, 405);
});

// --- A video the server removed -----------------------------------------------------------------

/** Marks a video as removed by retention: the column is migration 0005's, added here when missing. @param {any} env @param {string} id @param {string} [status] */
function remove(env, id, status) {
  try {
    env.DB.db.exec('ALTER TABLE videos ADD COLUMN media_removed_at INTEGER');
  } catch {
    // the column is already there
  }
  env.DB.run('UPDATE videos SET media_removed_at = ?, media_key = NULL' + (status ? ', status = ?' : '') + ' WHERE id = ?', ...[Date.now(), ...(status ? [status] : []), id]);
}

for (const status of ['ready', 'recording']) {
  test(`removed video (status ${status}): the steps page with a notice, no player, no Download, no media`, async () => {
    const { env } = makeEnv();
    const v = await readyVideo(env, { link: { allowDownload: true } });
    await sendPattern(env, v.id, SECTIONED());
    await putFile(env, v.id, 'poster.webp', webp(), 'image/webp');
    await putFile(env, v.id, 'transcript.json', JSON.stringify({ version: 1, language: 'en', durationMs: 1000, cues: [{ startMs: 1500, endMs: 2000, text: 'Said aloud.' }] }), 'application/json');
    remove(env, v.id, status);
    const res = await call(env, 'GET', `/v/${v.slug}`);
    assert.equal(res.status, 200);
    const text = await res.text();
    assert.match(text, /class="v-main v-main-steps"/);
    assert.ok(text.includes('<div class="v-notice" role="note"><span class="n-icon n-i-video-off" aria-hidden="true"></span><p>The video was removed to save space. The steps are below.</p></div>'));
    for (const gone of ['<video', 'data-player', '/media', '/download', 'chapters', 'v-step-time', 'data-tabs']) assert.ok(!text.includes(gone), gone);
    assert.match(text, /<p class="v-meta n-muted">[^<]* · 6 steps<\/p>/, 'no duration of a video that is gone');
    assert.equal([...stepsArea(text).matchAll(/<li class="n-step"/g)].length, 6);
    assert.ok(text.includes('<h3 class="v-section-title" id="section-4">Create the bucket</h3>'));
    // The poster, captions and pictures are still there; only the media is gone.
    for (const f of ['poster.webp', 'steps/step-01.webp', 'pattern.json']) assert.equal((await call(env, 'GET', `/v/${v.slug}/${f}`)).status, 200, f);
    assert.match(text, /<div class="n-tline" data-ms="1500">/, 'what was said is still there, as text');
    assert.equal((await call(env, 'GET', `/v/${v.slug}/media`)).status, 404);
    assert.equal((await call(env, 'GET', `/v/${v.slug}/download`)).status, 404);
    assert.equal((await call(env, 'GET', `/v/${v.slug}/chapters.vtt`)).status, 404);
  });
}

test('removed, then recorded again (a new upload, media_key set): not ready like any other video, nothing of the new recording served', async () => {
  const { env } = makeEnv();
  const v = await readyVideo(env, { link: { allowDownload: true } });
  await sendPattern(env, v.id, SECTIONED());
  await putFile(env, v.id, 'poster.webp', webp(), 'image/webp');
  await putFile(env, v.id, 'captions.vtt', 'WEBVTT\n', 'text/vtt');
  remove(env, v.id, 'recording');
  env.DB.run("UPDATE videos SET media_key = 'media/new-upload' WHERE id = ?", v.id); // the removal date stays until the upload completes
  const page = await call(env, 'GET', `/v/${v.slug}`);
  assert.equal(page.status, 200);
  const text = await page.text();
  assert.match(text, /This video is almost ready/);
  assert.ok(!text.includes('The video was removed'));
  for (const f of ['media', 'download', 'poster.webp', 'captions.vtt', 'pattern.json', 'steps/step-01.webp', 'chapters.vtt']) {
    assert.equal((await call(env, 'GET', `/v/${v.slug}/${f}`)).status, 503, f);
  }
});

test('removed video with no steps left: the notice and a plain line', async () => {
  const { env } = makeEnv();
  const v = await readyVideo(env);
  remove(env, v.id);
  const text = await (await call(env, 'GET', `/v/${v.slug}`)).text();
  assert.match(text, /The video was removed to save space\. The steps are below\./);
  assert.match(text, /There are no steps for this video\./);
});

test('a video that was not removed (or a 0.2 database with no such column) still shows its player', async () => {
  const { env } = makeEnv();
  const v = await readyVideo(env);
  assert.ok((await (await call(env, 'GET', `/v/${v.slug}`)).text()).includes('<video'));
  remove(env, v.id);
  env.DB.run('UPDATE videos SET media_removed_at = NULL WHERE id = ?', v.id);
  assert.ok((await (await call(env, 'GET', `/v/${v.slug}`)).text()).includes('<video'));
});

// --- A steps-only link with a transcript --------------------------------------------------------

test('a steps-only link with a transcript but no steps still has the Print button', async () => {
  const { env } = makeEnv();
  const { video } = await createVideo(env, { kind: 'steps', media: null, title: 'Said only' });
  await putFile(env, video.id, 'pattern.json', JSON.stringify({ ...PATTERN, steps: [] }), 'application/json');
  await putFile(env, video.id, 'transcript.json', JSON.stringify({ version: 1, language: 'en', durationMs: 9000, cues: [{ startMs: 0, endMs: 2000, text: 'Hello.' }] }), 'application/json');
  const text = await (await call(env, 'GET', `/v/${video.slug}`)).text();
  assert.ok(text.includes('data-print'));
  assert.ok(text.includes('panel-transcript'));
});

test('steps-only link with a transcript: the transcript section, times as text, nothing seeks', async () => {
  const { env } = makeEnv();
  const { video } = await createVideo(env, { kind: 'steps', media: null, title: 'Steps' });
  await sendPattern(env, video.id, SECTIONED());
  await putFile(env, video.id, 'transcript.json', JSON.stringify({
    version: 1, language: 'en', durationMs: 9000,
    cues: [{ startMs: 0, endMs: 2000, text: 'First line.' }, { startMs: 65000, endMs: 70000, text: XSS }],
  }), 'application/json');
  const text = await (await call(env, 'GET', `/v/${video.slug}`)).text();
  assert.ok(!text.includes('<video'));
  assert.match(text, /<h2 class="n-subtitle v-panel-title" id="h-steps" data-panel-title>Steps<\/h2>/, 'both headings are shown when there are two sections');
  assert.match(text, /<h2 class="n-subtitle v-panel-title" id="h-transcript" data-panel-title>Transcript<\/h2>/);
  assert.match(text, /<ol class="n-transcript v-lines v-lines-static" data-lines>/);
  assert.match(text, /<div class="n-tline" data-ms="65000"><span class="n-tline-time">1:05<\/span><span class="n-tline-text">&lt;script&gt;alert\(1\)&lt;\/script&gt;<\/span><\/div>/);
  assert.ok(!/<button class="n-tline"/.test(text), 'no seek buttons');
  assert.ok(text.includes('data-search'), 'search and Copy still work');
  assert.ok(text.indexOf('id="panel-steps"') < text.indexOf('id="panel-transcript"'), 'the steps come first');
  // Without a transcript the page is as before: the Steps heading stays visually hidden.
  const { video: bare } = await createVideo(env, { kind: 'steps', media: null, title: 'Bare' });
  await sendPattern(env, bare.id, JSON.stringify(PATTERN));
  const t2 = await (await call(env, 'GET', `/v/${bare.slug}`)).text();
  assert.match(t2, /<h2 class="n-subtitle v-panel-title n-vh" id="h-steps"/);
  assert.ok(!t2.includes('panel-transcript'));
});

// --- The summary under the title ----------------------------------------------------------------

/** Label -> value text of the summary on a page. @param {string} text */
const summaryRows = (text) =>
  Object.fromEntries([...text.matchAll(/<dt>([^<]*)<\/dt><dd>(.*?)<\/dd>/gs)].map((m) => [m[1], m[2].replace(/<li>/g, '|').replace(/<[^>]*>/g, '')]));

/** The page of a steps-only link with this pattern.json. @param {any} p @param {string} [title] */
async function pageWith(p, title = 'Create an R2 bucket') {
  const { env } = makeEnv();
  const { video } = await createVideo(env, { kind: 'steps', media: null, title });
  await sendPattern(env, video.id, JSON.stringify(p));
  return (await call(env, 'GET', `/v/${video.slug}`)).text();
}

test('summary, full Pattern: goal, done when, before you start, start at, recorded; on a video and a steps-only page', async () => {
  const { env } = makeEnv();
  const v = await readyVideo(env);
  assert.ok(!(await (await call(env, 'GET', `/v/${v.slug}`)).text()).includes('v-summary'), 'no Pattern, no summary');
  await sendPattern(env, v.id, JSON.stringify(PATTERN));
  for (const text of [await (await call(env, 'GET', `/v/${v.slug}`)).text(), await pageWith(PATTERN)]) {
    const rows = summaryRows(text);
    assert.deepEqual(Object.keys(rows), ['Goal', 'Done when', 'Before you start', 'Start at', 'Recorded']);
    assert.equal(rows.Goal, 'Create an R2 storage bucket named &quot;team-videos&quot; in the Cloudflare dashboard.');
    assert.equal(rows['Before you start'], '|You need a login for dash.cloudflare.com.|Have ready: the email address for &quot;Email&quot; (step 1) and the password for &quot;Password&quot; (step 2).');
    assert.equal(rows.Recorded, '13 Dec 2026 · Chrome 131 · 1440 x 900 window · Shuttle 0.1.0');
    assert.ok(text.includes('<a class="v-start" href="https://dash.cloudflare.com/login" title="https://dash.cloudflare.com/login" target="_blank" rel="noopener noreferrer">'));
    assert.ok(!text.includes('style='), 'no inline style (CSP)');
    assert.ok(text.indexOf('v-summary') < text.indexOf('<main'));
  }
});

test('summary: a goal that repeats the title is left out; a Pattern with nothing to say shows no block or empty label', async () => {
  const text = await pageWith({ ...PATTERN, goal: ' create an  R2 bucket. ' });
  assert.ok(!('Goal' in summaryRows(text)));
  assert.equal(summaryFrom({ goal: 'Old name', title: 'Old name' }, 'New name'), null, 'the link was renamed, the goal still repeats the first title');
  const bare = await pageWith({ schema: 'shuttle.pattern', schemaVersion: 1, steps: PATTERN.steps });
  assert.ok(!bare.includes('v-summary') && !bare.includes('<dt>'));
  assert.ok(!bare.includes('data-window'));
  for (const junk of [null, [], 'x', 5, { recordedWith: 5, viewport: 'x', preconditions: 'x', hiddenValues: [null, 3], startUrl: 7, goal: {} }]) {
    assert.equal(summaryFrom(junk, 't'), null);
  }
  assert.equal(summaryFrom({ createdAt: '2026-12-13T15:04:11.000Z' }, 't'), null, 'the date alone is already in the line under the title');
  const size = (/** @type {number} */ devicePixelRatio) => summaryFrom({ recordedWith: { browser: 'Chrome 131' }, viewport: { width: 1280, height: 720, devicePixelRatio } }, 't')?.recorded;
  assert.equal(size(1), 'Chrome 131', 'the size written when none was recorded is not stated');
  assert.equal(size(2), 'Chrome 131 · 1280 x 720 window');
  assert.equal(summaryFrom({ createdAt: 'nonsense', recordedWith: { browser: 'Chrome 131' } }, 't')?.recorded, 'Chrome 131');
});

test('summary: hostile text is escaped and an address that is not http(s) is never linked or shown', async () => {
  const text = await pageWith({
    ...PATTERN, goal: XSS, expectedResult: `${XSS}\u202e`, preconditions: [XSS], startUrl: 'javascript:alert(1)',
    hiddenValues: [{ step: 1, kind: XSS, field: XSS }], recordedWith: { app: 'x', version: XSS, browser: XSS },
  });
  assert.equal([...text.matchAll(/<script/g)].length, 1, 'only viewer.js');
  assert.ok(!text.includes('javascript:') && !text.includes('\u202e'));
  assert.ok(!('Start at' in summaryRows(text)));
  for (const bad of ['data:text/html,x', 'file:///C:/x', ' JaVaScRiPt:alert(1)', 'java\nscript:alert(1)', '//evil.test', '', null]) assert.equal(startAddress(bad), null, String(bad));
  const quote = String(summaryHtml(summaryFrom({ startUrl: 'https://a.test/"onmouseover="x' }, 't')));
  assert.ok(!/href="[^"]*" ?onmouseover/.test(quote));
});

test('summary: the start address is short on screen but the host is always whole; hidden parts are not linked', () => {
  const long = startAddress(`https://bank.test.${'a'.repeat(60)}.evil.test/${'p'.repeat(80)}?q=1`);
  assert.ok(long?.short.startsWith(`bank.test.${'a'.repeat(60)}.evil.test/ppp`) && long.short.endsWith('p…'));
  assert.ok(long?.full.endsWith('?q=1'));
  assert.equal(startAddress('https://user:pw@a.test/')?.full, 'https://a.test/');
  assert.equal(startAddress('https://a.test/')?.short, 'a.test');
  const open = ['http', '://a.test/x'].join('');
  assert.equal(startAddress(open)?.short, open, 'not https: said on screen');
  assert.ok(startAddress(`https://a.test/${'p'.repeat(2048 - 15)}`));
  assert.equal(startAddress(`https://a.test/${'p'.repeat(2049 - 15)}`), null, 'a cut address would be another address');
  const hidden = startAddress('https://a.test/[hidden]/x');
  assert.equal(hidden?.href, null);
  assert.ok(!String(summaryHtml(summaryFrom({ startUrl: 'https://a.test/[hidden]/x' }, 't'))).includes('<a '));
});

test('summary: sites and repeated values are joined, and a long list of values is cut short', () => {
  const s = summaryFrom({
    preconditions: ['The user is signed in to a.test if the site needs it.', 'The user is signed in to b.test if the site needs it.', 'Have the invoice open.'],
    hiddenValues: [...[2, 5].map((step) => ({ step, kind: 'code', field: 'PIN' })), { step: 3, kind: 'card', field: 'Expiry' }, ...Array.from({ length: 9 }, (_, i) => ({ step: 10 + i, kind: 'custom', field: `F${i}` }))],
  }, 't');
  assert.deepEqual(s?.before.slice(0, 2), ['Sign in to a.test and b.test if the site needs it.', 'Have the invoice open.']);
  assert.match(s?.before[2] ?? '', /^Have ready: the code for "PIN" \(steps 2 and 5\), the card details for "Expiry" \(step 3\), .* and 5 more \(the steps say which\)\.$/);
});

test('the page points an agent at ai.md and pattern.json, only when they are there and never from the password page', async () => {
  const { env } = makeEnv();
  const v = await readyVideo(env, { link: { password: { salt: 'AAAAAAAAAAAAAAAAAAAAAA', iterations: 600000, key: 'k'.repeat(43) } } });
  await sendPattern(env, v.id, JSON.stringify(PATTERN));
  await putFile(env, v.id, 'ai.md', '# x', 'text/markdown');
  const gate = await (await call(env, 'GET', `/v/${v.slug}`)).text();
  assert.ok(!/rel="alternate"|v-summary|ai\.md|pattern\.json/.test(gate));
  const open = await readyVideo(env);
  assert.ok(!(await (await call(env, 'GET', `/v/${open.slug}`)).text()).includes('rel="alternate"'));
  await sendPattern(env, open.id, JSON.stringify(PATTERN));
  await putFile(env, open.id, 'ai.md', '# x', 'text/markdown');
  const text = await (await call(env, 'GET', `/v/${open.slug}`)).text();
  assert.ok(text.includes(`<link rel="alternate" type="text/markdown" href="/v/${open.slug}/ai.md" title="Text for AI">`));
  assert.ok(text.includes(`<link rel="alternate" type="application/json" href="/v/${open.slug}/pattern.json" title="Steps file">`));
});

// --- Print --------------------------------------------------------------------------------------

test('the crop data: the element of each step and the recorded window, only as whole numbers', async () => {
  const text = await pageWith(PATTERN);
  assert.ok(text.includes('data-window="1440"'));
  assert.ok(text.includes('data-step="5" data-box="1186 148 134 36"'));
  const box = (/** @type {any} */ bbox) => stepsFromPattern({ steps: [{ target: { bbox } }] })[0].box;
  assert.equal(box({ x: -4, y: 0, width: 10, height: 5 }), '-4 0 10 5');
  for (const bad of [null, 'x', {}, { x: 1, y: 1, width: 0, height: 5 }, { x: '1"', y: 1, width: 5, height: 5 }, { x: 1.5, y: 1, width: 5, height: 5 }]) assert.equal(box(bad), null);
  assert.equal(stepsFromPattern({ steps: [{}, null, { target: null }] })[2].box, null);
  assert.equal(windowText({ viewport: { width: 1000, height: 800 } }), '1000');
  assert.equal(windowText({ viewport: { width: 0, height: 800 } }), null);
});

test('Print or save as PDF: a labelled button for JS only, shown when there are steps; the link only for the printout', async () => {
  const { env } = makeEnv();
  const v = await readyVideo(env);
  let text = await (await call(env, 'GET', `/v/${v.slug}`)).text();
  assert.ok(!text.includes('data-print'), 'no steps, nothing to print');
  await sendPattern(env, v.id, JSON.stringify(PATTERN));
  text = await (await call(env, 'GET', `/v/${v.slug}`)).text();
  assert.ok(text.includes('<button class="n-btn" type="button" data-print data-js hidden><span class="n-icon n-i-print" aria-hidden="true"></span><span>Print or save as PDF</span></button>'));
  assert.ok(text.includes(`<span class="v-print-only v-foot-link"> · https://shuttle.test/v/${v.slug}</span>`));
  assert.ok(!/\son[a-z]+=/.test(text) && !text.includes('style='), 'no inline handler or style (CSP)');
});

test('viewer.css print block: the light tokens match tokens.css, and the printout rules are there', () => {
  const dir = new URL('../public/assets/v1/', import.meta.url);
  const tokens = readFileSync(new URL('tokens.css', dir), 'utf8').replace(/\r\n/g, '\n');
  const css = readFileSync(new URL('viewer.css', dir), 'utf8').replace(/\r\n/g, '\n');
  const print = css.slice(css.indexOf('@media print {'));
  const light = /** @param {string} block */ (block) => new Map([...block.matchAll(/(--[a-z0-9-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
  // tokens.css: the first :root block (neutrals) and the first accent block, before any dark media.
  const neutrals = light(tokens.slice(tokens.indexOf(':root,'), tokens.indexOf('@media (prefers-color-scheme: dark)')));
  const accentStart = tokens.indexOf('--accent: #');
  const accent = light(tokens.slice(accentStart, tokens.indexOf('@media (prefers-color-scheme: dark)', accentStart)));
  const printVars = light(print.slice(print.indexOf(':root,'), print.indexOf('html,')));
  assert.ok(printVars.size > 30);
  for (const [name, value] of printVars) {
    const want = neutrals.get(name) ?? accent.get(name);
    assert.equal(value, want, `${name} in the print block differs from the light value in tokens.css`);
  }
  assert.match(print, /color-scheme: light;/);
  assert.match(print, /\.n-step \{[^}]*break-inside: avoid;/);
  assert.match(print, /\.v-section-title \{[^}]*break-after: avoid;/);
  assert.match(print, /max-height: 95mm;/);
  assert.match(print, /\.v-main-video \[data-panel='transcript'\]/, 'the transcript is hidden under the video layout only');
});
