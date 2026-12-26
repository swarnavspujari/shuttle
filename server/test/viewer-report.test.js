// @ts-check
/** A bug report on the share page: its two texts first, escaped, also without steps. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { makeEnv, call, readyVideo, createVideo, putFile } from './helpers.js';
import { checkPattern } from '../src/validate.js';
import { reportFrom } from '../src/viewer/report.js';

const PATTERN = JSON.parse(readFileSync(new URL('./fixtures/pattern.json', import.meta.url), 'utf8'));
const XSS = '<script>alert(1)</script>';
const REPORT = { type: 'bug', expected: 'The export downloads.', actual: 'A blank page opens.\nTwice.' };

/** @param {any} p @param {'video'|'steps'} [kind] */
async function pageOf(p, kind = 'video') {
  const { env } = makeEnv();
  const v = kind === 'video' ? await readyVideo(env) : (await createVideo(env, { kind: 'steps', media: undefined })).video;
  const res = await putFile(env, v.id, 'pattern.json', JSON.stringify(p), 'application/json');
  assert.equal(res.status, 200, await res.clone().text());
  await putFile(env, v.id, 'ai.md', '# x', 'text/markdown');
  const text = await (await call(env, 'GET', `/v/${v.slug}`)).text();
  return { text, env, v };
}

test('the two texts come after the title and before the summary and the player', async () => {
  const { text } = await pageOf({ ...PATTERN, report: REPORT });
  const order = ['<h1', 'id="h-report">Bug report</h2>', '<dt>What I expected</dt><dd>The export downloads.</dd>', '<dt>What happened instead</dt><dd>A blank page opens.\nTwice.</dd>', 'class="v-summary"', '<main'].map((s) => text.indexOf(s));
  assert.ok(order.every((i) => i > 0), String(order));
  assert.deepEqual([...order].sort((a, b) => a - b), order);
});

test('a guide, null and a type this version does not know show no report', async () => {
  for (const report of [undefined, null, { type: 'idea', expected: 'x' }]) {
    assert.ok(!(await pageOf({ ...PATTERN, report })).text.includes('v-report'));
  }
  for (const junk of [null, 5, [], { report: 'bug' }, { report: [] }]) assert.equal(reportFrom(junk), null);
});

test('hostile text is escaped and direction characters are removed', async () => {
  const { text } = await pageOf({ ...PATTERN, report: { type: 'bug', expected: XSS, actual: `"'><img src=x> ‮y` } });
  assert.equal([...text.matchAll(/<script/g)].length, 1, 'only viewer.js');
  assert.ok(text.includes('<dd>&lt;script&gt;alert(1)&lt;/script&gt;</dd>'));
  assert.ok(!text.includes('<img src=x>') && !text.includes('‮'));
});

test('an empty text is left out; with both empty only the label shows', async () => {
  const one = (await pageOf({ ...PATTERN, report: { type: 'bug', actual: 'Broken.' } })).text;
  assert.ok(!one.includes('What I expected') && one.includes('<dd>Broken.</dd>'));
  const none = (await pageOf({ ...PATTERN, report: { type: 'bug' } })).text;
  assert.ok(none.includes('id="h-report"') && !none.includes('What happened instead'));
});

test('a video without steps: no Steps tab, panel or count, no chapters, printing is offered', async () => {
  const { text, env, v } = await pageOf({ ...PATTERN, steps: [], hiddenValues: [], report: REPORT });
  assert.ok(text.includes('v-report') && text.includes('data-print') && text.includes('data-copy-ai'));
  assert.ok(!/tab-steps|panel-steps|0 steps|kind="chapters"/.test(text));
  assert.equal((await call(env, 'GET', `/v/${v.slug}/chapters.vtt`)).status, 404);
});

test('a steps capture without steps: the page is there and says nothing about missing steps', async () => {
  const { text } = await pageOf({ ...PATTERN, kind: 'steps', video: null, steps: [], hiddenValues: [], report: REPORT }, 'steps');
  assert.ok(text.includes('What happened instead'));
  assert.ok(!/0 steps|no steps yet|panel-steps/.test(text));
});

test('checkPattern: report is optional; texts are 1 to 1000 characters', () => {
  /** @param {unknown} report */
  const check = (report) => checkPattern(JSON.stringify({ schema: 'shuttle.pattern', schemaVersion: 1, steps: [], report }));
  for (const good of [undefined, null, { type: 'bug' }, { type: 'bug', expected: null, actual: '\u{1f600}'.repeat(1000) }, { type: 'idea' }]) assert.deepEqual(check(good), { stepCount: 0 });
  for (const bad of ['bug', [], {}, { type: 5 }, { type: 'bug', expected: '' }, { type: 'bug', actual: 'x'.repeat(1001) }]) assert.throws(() => check(bad), /report/);
});
