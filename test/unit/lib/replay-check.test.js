// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkStepOf, combineFindings, describeResult, originPattern, originsToCheck, reportText, urlMatches, urlPatternSource } from '../../../src/lib/replay-check.js';
import { GOLDEN_PATTERN } from './golden.js';

test('urlMatches: * stands for one path segment, a trailing slash, the fragment and extra query parameters do not matter', () => {
  const pattern = 'https://dash.cloudflare.com/*/r2/new';
  assert.ok(urlMatches('https://dash.cloudflare.com/5f2c0a9d8e7b6a5f4c3d2e1f0a9b8c7d/r2/new', pattern));
  assert.ok(urlMatches('https://dash.cloudflare.com/other/r2/new/', pattern));
  assert.ok(urlMatches('https://dash.cloudflare.com/other/r2/new?x=1#top', pattern));
  assert.ok(!urlMatches('https://dash.cloudflare.com/r2/new', pattern));
  assert.ok(!urlMatches('https://dash.cloudflare.com/a/b/r2/new', pattern));
  assert.ok(!urlMatches('https://dash.cloudflare.com/a/r2/newer', pattern));
  assert.ok(!urlMatches('https://evil.example/a/r2/new', pattern));
  assert.ok(!urlMatches('https://dash.cloudflare.com.evil.example/a/r2/new', pattern));
  assert.ok(!urlMatches('http://dash.cloudflare.com/a/r2/new', pattern));
});

test('urlMatches: query parameters of the pattern must be present, with * for any value', () => {
  assert.ok(urlMatches('https://x.example/list?page=2&sort=name', 'https://x.example/list?sort=name'));
  assert.ok(!urlMatches('https://x.example/list?sort=date', 'https://x.example/list?sort=name'));
  assert.ok(!urlMatches('https://x.example/list', 'https://x.example/list?sort=name'));
  assert.ok(urlMatches('https://x.example/list?id=abc', 'https://x.example/list?id=*'));
  assert.ok(!urlMatches('https://x.example/list?idx=abc', 'https://x.example/list?id=*'));
  assert.ok(urlMatches('https://x.example/list#frag', 'https://x.example/list'));
  assert.ok(urlMatches('https://x.example/', 'https://x.example/'));
  assert.ok(urlMatches('https://x.example/', 'https://x.example'));
  assert.ok(urlMatches('https://x.example/a/b/home', 'https://x.example/[hidden]/b/home'));
  assert.ok(!urlMatches('https://x.example/a/b', ''));
});

test('urlPatternSource is an anchored regular expression that cannot be tricked by regex characters in the pattern', () => {
  const source = urlPatternSource('https://x.example/a.b(c)?q=1+1');
  assert.ok(new RegExp(source).test('https://x.example/a.b(c)?q=1+1'));
  assert.ok(!new RegExp(source).test('https://x.example/aXb(c)?q=1+1'));
  assert.ok(source.startsWith('^') && source.endsWith('$'));
});

test('checkStepOf takes the page, frames, role and at most five selectors of a step', () => {
  const step = structuredClone(GOLDEN_PATTERN.steps[4]);
  const spec = checkStepOf(step);
  assert.equal(spec.urlPattern, 'https://dash.cloudflare.com/*/r2/overview');
  assert.equal(spec.frame, null);
  assert.equal(spec.role, 'button');
  assert.equal(spec.name, 'Create bucket');
  assert.equal(spec.selectors.length, 5);
  const nav = checkStepOf({ ...step, target: null, frame: [{ url: 'https://f.example/a', selectors: [] }] });
  assert.deepEqual(nav.selectors, []);
  assert.deepEqual(nav.frame, ['https://f.example/a']);
});

/** @param {Partial<import('../../../src/lib/replay-check.js').FrameFinding>} f */
const frame = (f) => ({ frameId: 0, href: 'https://x.example/', depth: 0, counts: [], ...f });
const spec = (/** @type {number} */ n, /** @type {string[]|null} */ frames = null) => ({
  urlPattern: 'https://x.example/',
  frame: frames,
  role: null,
  name: null,
  selectors: Array.from({ length: n }, (_, i) => ({ kind: ['role', 'testid', 'css'][i] ?? 'css', matches: 1 })),
});

test('combineFindings: the first selector with exactly one match wins, and its rank is reported', () => {
  assert.deepEqual(combineFindings(spec(3), [frame({ counts: [1, 1, 1] })]).result, { status: 'ok', rank: 1, kind: 'role', matches: 1 });
  assert.deepEqual(combineFindings(spec(3), [frame({ counts: [0, 1, 1] })]).result, { status: 'ok', rank: 2, kind: 'testid', matches: 1 });
  assert.deepEqual(combineFindings(spec(3), [frame({ counts: [2, 0, 1] })]).result, { status: 'ok', rank: 3, kind: 'css', matches: 1 });
});

test('combineFindings: missing when nothing matches, ambiguous when only many match', () => {
  assert.deepEqual(combineFindings(spec(3), [frame({ counts: [0, 0, 0] })]).result, { status: 'missing', rank: null, kind: null, matches: 0 });
  assert.deepEqual(combineFindings(spec(3), [frame({ counts: [0, 3, 0] })]).result, { status: 'ambiguous', rank: 2, kind: 'testid', matches: 3 });
  assert.equal(combineFindings(spec(2), []).result.status, 'missing');
});

test('combineFindings: a step in a frame is looked for only in frames at that depth with that address', () => {
  const inner = spec(1, ['https://pay.example/frame']);
  const frames = [
    frame({ frameId: 0, counts: [0] }),
    frame({ frameId: 4, href: 'https://pay.example/frame', depth: 1, counts: [1] }),
    frame({ frameId: 5, href: 'https://ads.example/x', depth: 1, counts: [1] }),
  ];
  const { result, frameId } = combineFindings(inner, frames);
  assert.equal(result.status, 'ok');
  assert.equal(frameId, 4);
  assert.equal(combineFindings(inner, [frame({ frameId: 5, href: 'https://ads.example/x', depth: 1, counts: [1] })]).result.status, 'missing');
  // The same element counted in the top page does not count for a step in a frame.
  assert.equal(combineFindings(inner, [frame({ counts: [1] })]).result.status, 'missing');
});

test('describeResult and reportText say it in plain words', () => {
  assert.equal(describeResult({ status: 'ok', rank: 1, kind: 'role', matches: 1 }), 'Found by its name and kind.');
  assert.equal(describeResult({ status: 'ok', rank: 2, kind: 'testid', matches: 1 }), 'Found by its test name. The first way no longer works.');
  assert.equal(describeResult({ status: 'page-mismatch', rank: null, kind: null, matches: 0 }), 'Not on this page. Open the page for this step, then Continue.');
  const steps = [
    { index: 1, instruction: 'Click the "A" button.', status: /** @type {const} */ ('ok'), rank: 1, kind: 'role', matches: 1 },
    { index: 2, instruction: 'Click the "B" button.', status: /** @type {const} */ ('missing'), rank: null, kind: null, matches: 0 },
    { index: 3, instruction: 'Click the "C" button.', status: /** @type {const} */ ('pending'), rank: null, kind: null, matches: 0 },
  ];
  assert.equal(
    reportText({ title: 'Demo', checkedAt: '2026-12-15 10:00 UTC', steps }),
    [
      'Shuttle check: Demo',
      'Checked 2 of 3 steps on 2026-12-15 10:00 UTC: 1 ok, 1 missing, 1 not checked.',
      'Nothing was clicked, typed or changed on the page.',
      '',
      '1. ok: Click the "A" button.',
      '2. missing: Click the "B" button.',
      '   Not found. The page may have changed.',
      '3. not checked: Click the "C" button.',
      '',
    ].join('\n'),
  );
});

test('originPattern and originsToCheck name only the sites a Pattern visits', () => {
  assert.equal(originPattern('https://Dash.Cloudflare.com/a/b?x=1'), 'https://dash.cloudflare.com/*');
  assert.equal(originPattern('http://127.0.0.1:8787/x'), 'http://127.0.0.1:8787/*');
  assert.equal(originPattern('chrome://settings'), null);
  assert.equal(originPattern('https://*.example/'), null);
  const p = structuredClone(GOLDEN_PATTERN);
  p.steps[2].frame = [{ url: 'https://pay.example/frame', selectors: [] }];
  assert.deepEqual(originsToCheck(p), ['https://dash.cloudflare.com/*', 'https://pay.example/*']);
});

test('an element found out of view is said to be out of view', () => {
  assert.equal(
    describeResult({ status: 'ok', rank: 1, kind: 'role', matches: 1, offscreen: true }),
    'Found by its name and kind. It is out of view: scroll to it yourself.',
  );
});
