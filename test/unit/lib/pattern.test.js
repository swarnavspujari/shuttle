// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { autoExpectedResult, autoPreconditions, buildPattern, keptSteps, patternSteps, screenshotName, serializePattern, stepVideoMs, validatePattern } from '../../../src/lib/pattern.js';
import { GOLDEN_PATTERN } from './golden.js';

const G = GOLDEN_PATTERN;

/**
 * The recorded steps of the worked example as the offscreen step store keeps them: no index,
 * no videoMs, no screenshot name, no urlPattern, no instruction.
 */
function recordedSteps() {
  return G.steps.map((s) => {
    /** @type {Record<string, any>} */
    const r = structuredClone(s);
    delete r['index'];
    delete r['videoMs'];
    delete r['instruction'];
    delete r['screenshot'];
    r['shotFile'] = `${s.id}.webp`;
    r['page'] = { url: s.page.url, title: s.page.title };
    r['after'] = s.after ? { url: s.after.url, title: s.after.title } : null;
    return r;
  });
}

const BUILD = () => ({
  video: {
    id: G.id,
    kind: /** @type {'video'|'steps'} */ ('video'),
    durationMs: 184_000,
    edits: /** @type {import('../../../src/shared/types.js').Edits} */ ({ trimStartMs: 3000, trimEndMs: 180_000, cuts: [] }),
    viewport: G.viewport,
  },
  steps: recordedSteps(),
  title: G.title,
  goal: G.goal,
  createdAt: G.createdAt,
  appVersion: '0.1.0',
  browser: 'Chrome 131',
  link: G.video?.link ?? null,
  durationMs: 177_000,
});

test('pattern-format 5.1 golden: buildPattern from recorded steps makes exactly the worked example', () => {
  assert.deepEqual(buildPattern(BUILD()), G);
});

test('pattern-format 5.1 golden: the example validates and survives serialize and parse', () => {
  assert.deepEqual(validatePattern(G), { ok: true });
  const text = serializePattern(G);
  assert.deepEqual(JSON.parse(text), G);
  assert.deepEqual(validatePattern(JSON.parse(text)), { ok: true });
});

test('1.1 serializePattern: 2-space JSON, documented key order, one newline at the end', () => {
  const text = serializePattern(G);
  assert.ok(text.endsWith('}\n') && !text.endsWith('\n\n'));
  assert.ok(text.startsWith('{\n  "schema": "shuttle.pattern",\n  "schemaVersion": 1,\n  "id": '));
  assert.deepEqual(Object.keys(JSON.parse(text)), ['schema', 'schemaVersion', 'id', 'title', 'goal', 'kind', 'createdAt', 'recordedWith', 'video', 'startUrl', 'origins', 'viewport', 'preconditions', 'expectedResult', 'hiddenValues', 'steps']);
  const step = JSON.parse(text).steps[4];
  assert.deepEqual(Object.keys(step), ['index', 'id', 'action', 'timestampMs', 'videoMs', 'page', 'frame', 'target', 'value', 'key', 'redacted', 'redactedKind', 'after', 'screenshot', 'instruction', 'edited']);
  assert.deepEqual(Object.keys(step.target), ['role', 'name', 'tag', 'text', 'label', 'placeholder', 'inputType', 'selectors', 'bbox', 'inShadowDom']);
  assert.deepEqual(step.target.selectors.map((/** @type {any} */ s) => Object.keys(s)), [
    ['kind', 'role', 'name', 'matches'],
    ['kind', 'attribute', 'value', 'css', 'matches'],
    ['kind', 'css', 'matches'],
    ['kind', 'value', 'exact', 'matches', 'nth'],
    ['kind', 'xpath', 'matches'],
  ]);
});

test('1.1 serializePattern: shuffled keys are put back in order, frames and nulls are kept', () => {
  const messy = {
    steps: [{ edited: false, instruction: 'x', screenshot: null, after: null, redactedKind: null, redacted: false, key: null, value: null, target: null,
      frame: [{ selectors: [{ matches: 1, css: 'iframe', kind: 'css' }], url: 'https://f.test/' }], page: { title: 't', urlPattern: 'u', url: 'u' }, videoMs: null, timestampMs: 0, action: 'click', id: 's_a', index: 1 }],
    title: 'T', schemaVersion: 1, schema: 'shuttle.pattern', id: 'v_x', video: null, kind: 'steps', extra: 1, goal: '', createdAt: 'c',
    recordedWith: { browser: 'b', version: 'v', app: 'Shuttle' }, startUrl: '', origins: [], viewport: { devicePixelRatio: 1, height: 2, width: 1 },
    preconditions: [], expectedResult: '', hiddenValues: [],
  };
  const parsed = JSON.parse(serializePattern(/** @type {any} */ (messy)));
  assert.deepEqual(Object.keys(parsed).slice(0, 4), ['schema', 'schemaVersion', 'id', 'title']);
  assert.equal(Object.keys(parsed).at(-1), 'extra');
  assert.deepEqual(Object.keys(parsed.viewport), ['width', 'height', 'devicePixelRatio']);
  assert.deepEqual(Object.keys(parsed.steps[0].frame[0]), ['url', 'selectors']);
  assert.deepEqual(Object.keys(parsed.steps[0].frame[0].selectors[0]), ['kind', 'css', 'matches']);
});

test('1.2 screenshotName: two digits, three from 100', () => {
  assert.equal(screenshotName(1), 'steps/step-01.webp');
  assert.equal(screenshotName(12), 'steps/step-12.webp');
  assert.equal(screenshotName(123), 'steps/step-123.webp');
});

test('1.5 autoPreconditions: sign in when a password was typed or the page looks like sign-in, else assume signed in', () => {
  const s = (/** @type {string} */ url, /** @type {Record<string, any>} */ over = {}) => ({ action: 'click', page: { url, title: 'Home' }, ...over });
  assert.deepEqual(autoPreconditions([s('https://a.test/x', { redactedKind: 'password' })]), ['The user can sign in to a.test.']);
  assert.deepEqual(autoPreconditions([s('https://a.test/login')]), ['The user can sign in to a.test.']);
  assert.deepEqual(autoPreconditions([s('https://a.test/x', { page: { url: 'https://a.test/x', title: 'Sign in to A' } })]), ['The user can sign in to a.test.']);
  assert.deepEqual(autoPreconditions([s('https://a.test/x')]), ['The user is signed in to a.test if the site needs it.']);
  assert.deepEqual(autoPreconditions([s('https://a.test/x', { action: 'navigate' })]), []);
  assert.deepEqual(
    autoPreconditions([s('https://a.test/x'), s('https://b.test:8080/y', { redactedKind: 'password' }), s('https://a.test/z')]),
    ['The user is signed in to a.test if the site needs it.', 'The user can sign in to b.test:8080.'],
  );
  assert.deepEqual(autoPreconditions([]), []);
  assert.equal(autoPreconditions(Array.from({ length: 15 }, (_, i) => s(`https://h${i}.test/x`))).length, 10);
});

test('1.5 autoExpectedResult: the end state (the page that opens, or the page the last step leaves open), never the last step again', () => {
  assert.equal(autoExpectedResult([{ after: { title: 'Saved', urlPattern: 'https://a.test/*/done' } }]), 'The "Saved" page opens (https://a.test/*/done).');
  const page = { url: 'https://a.test/keys', urlPattern: 'https://a.test/keys', title: 'API keys' };
  const done = autoExpectedResult([{ page, after: null }, { page, after: null }]);
  assert.equal(done, 'After step 2, the "API keys" page (https://a.test/keys) is open and shows no error.');
  assert.ok(!/last step is done|click/i.test(done));
  assert.equal(autoExpectedResult([{ page: { url: 'https://a.test/', title: '' }, after: null }]), 'After step 1, the page (https://a.test/) is open and shows no error.');
  assert.equal(autoExpectedResult([]), '');
});

test('buildPattern: steps-only has no video and no videoMs; goal defaults to the title; index and screenshot are set by position', () => {
  const input = BUILD();
  input.video.kind = 'steps';
  delete (/** @type {any} */ (input)).goal;
  input.steps[2]['shotFile'] = null;
  const p = buildPattern(input);
  assert.equal(p.kind, 'steps');
  assert.equal(p.video, null);
  assert.equal(p.goal, p.title);
  assert.ok(p.steps.every((s) => s.videoMs === null));
  assert.deepEqual(p.steps.map((s) => s.screenshot), ['steps/step-01.webp', 'steps/step-02.webp', null, 'steps/step-04.webp', 'steps/step-05.webp', 'steps/step-06.webp']);
  assert.deepEqual(validatePattern(p), { ok: true });
});

test('buildPattern: videoMs follows the edit list', () => {
  const input = BUILD();
  input.video.edits = { trimStartMs: 3000, trimEndMs: null, cuts: [{ startMs: 7000, endMs: 8000 }] };
  const p = buildPattern(input);
  assert.deepEqual(p.steps.map((s) => s.videoMs), [3120, 5840, 7200, 14_950, 23_400, 37_030]);
});

test('T-15: buildPattern leaves out steps inside a trimmed or cut part, with their value, address and picture', () => {
  const input = BUILD();
  // Step 2 (9840 ms) is inside the cut; step 6 (41 030 ms) is after the trimmed end.
  input.video.edits = { trimStartMs: 3000, trimEndMs: 40_000, cuts: [{ startMs: 7000, endMs: 10_000 }] };
  const recorded = input.steps;
  // As recorded since 0.3.1: with the time of the picture (0.3.0: the next test but one).
  for (const s of recorded) s['shotMs'] = s['timestampMs'];
  Object.assign(/** @type {Record<string, any>} */ (recorded[1]), { action: 'type', value: 'said-only-in-the-cut', page: { url: 'https://cut.example/only-here', title: 'Cut page' } });
  const p = buildPattern(input);
  assert.deepEqual(p.steps.map((s) => s.id), [recorded[0]?.['id'], recorded[2]?.['id'], recorded[3]?.['id'], recorded[4]?.['id']]);
  assert.deepEqual(p.steps.map((s) => s.index), [1, 2, 3, 4]);
  assert.deepEqual(p.steps.map((s) => s.screenshot), ['steps/step-01.webp', 'steps/step-02.webp', 'steps/step-03.webp', 'steps/step-04.webp']);
  assert.ok(p.steps.every((s) => s.videoMs !== null));
  const text = serializePattern(p);
  for (const gone of [String(recorded[1]?.['id']), String(recorded[5]?.['id']), 'said-only-in-the-cut', 'cut.example']) {
    assert.ok(!text.includes(gone), gone);
  }
  assert.deepEqual(validatePattern(p), { ok: true });
  // Steps-only videos have no edits: every step stays.
  input.video.kind = 'steps';
  assert.equal(buildPattern(input).steps.length, recorded.length);
});

test('T-12: buildPattern never keeps a value of a hidden step, and removes secrets from addresses again', () => {
  const input = BUILD();
  input.steps[1]['value'] = 'hunter2';
  input.steps[0]['redactedKind'] = null;
  input.steps[0]['redacted'] = true;
  input.steps[2]['page'] = { url: 'https://user:pw@dash.cloudflare.com/login?token=abc&x=1#access_token=zzz', title: 'Log in' };
  input.steps[2]['frame'] = [{ url: 'https://f.test/?key=1', selectors: [{ kind: 'css', css: 'iframe', matches: 1 }] }];
  const p = buildPattern(input);
  assert.equal(p.steps[1]?.value, null);
  assert.equal(p.steps[0]?.redactedKind, 'private-field');
  assert.equal(p.steps[2]?.page.url, 'https://dash.cloudflare.com/login?x=1');
  assert.equal(p.steps[2]?.frame?.[0]?.url, 'https://f.test/');
  assert.ok(!serializePattern(p).includes('hunter2'));
  assert.deepEqual(validatePattern(p), { ok: true });
});

test('buildPattern: raw candidates are ranked, strings are cut and cleaned, defaults fill gaps', () => {
  const input = BUILD();
  input.steps = [{
    id: 's_abc', action: 'click', timestampMs: 5, page: { url: 'https://a.test/p', title: `T\u202e${'t'.repeat(500)}` }, frame: null, after: null,
    target: { role: '', name: `${'n'.repeat(300)}\nx`, tag: 'BUTTON', text: 'n', label: ' ', placeholder: null, inputType: null, bbox: { x: 1.4, y: 2.6, width: 3, height: 4 }, inShadowDom: 1,
      candidates: [{ kind: 'xpath', xpath: '/html/body/button', matches: 1 }, { kind: 'role', role: 'button', name: 'Go', matches: 1 }] },
    value: 'v', key: null,
  }];
  input.video.viewport = /** @type {any} */ (null);
  input.video.edits = { trimStartMs: 0, trimEndMs: null, cuts: [] };
  input.title = '   ';
  const p = buildPattern(input);
  const step = p.steps[0];
  assert.equal(p.title, 'Untitled');
  assert.deepEqual(p.viewport, { width: 1280, height: 720, devicePixelRatio: 1 });
  assert.equal(step?.page.title.length, 200);
  assert.equal(step?.target?.name.length, 120);
  assert.equal(step?.target?.role, 'generic');
  assert.equal(step?.target?.tag, 'button');
  assert.equal(step?.target?.label, null);
  assert.deepEqual(step?.target?.bbox, { x: 1, y: 3, width: 3, height: 4 });
  assert.equal(step?.target?.inShadowDom, true);
  assert.deepEqual(step?.target?.selectors.map((s) => s.kind), ['role', 'xpath']);
  assert.equal(step?.instruction.startsWith('Click the'), true);
  assert.deepEqual(validatePattern(p), { ok: true });
  assert.equal(p.steps.length, 1);
  const many = BUILD();
  many.steps = Array.from({ length: 320 }, () => recordedSteps()[2] ?? {});
  assert.equal(buildPattern(many).steps.length, 300);
});

test('buildPattern: an author-written instruction is kept, and an empty pattern is valid', () => {
  const input = BUILD();
  input.steps[0]['instruction'] = 'Put in the email';
  input.steps[0]['edited'] = true;
  const p = buildPattern(input);
  assert.equal(p.steps[0]?.instruction, 'Put in the email');
  assert.equal(p.steps[0]?.edited, true);
  const none = BUILD();
  none.steps = [];
  const empty = buildPattern(none);
  assert.deepEqual(validatePattern(empty), { ok: true });
  assert.equal(empty.startUrl, '');
  assert.equal(empty.expectedResult, '');
});

/**
 * Applies `mutate` to a copy of the example and returns the validation errors.
 * @param {(p: any) => void} mutate
 * @returns {string[]}
 */
function errorsAfter(mutate) {
  const copy = structuredClone(G);
  mutate(copy);
  const r = validatePattern(copy);
  return r.ok ? [] : r.errors;
}

test('1.6 validatePattern: top-level rules, one failing case each', () => {
  /** @type {[string, (p: any) => void, RegExp][]} */
  const cases = [
    ['schema', (p) => (p.schema = 'other'), /schema must be/],
    ['schemaVersion', (p) => (p.schemaVersion = 2), /schemaVersion/],
    ['id', (p) => (p.id = 'x_123'), /id must/],
    ['title empty', (p) => (p.title = ''), /title/],
    ['title long', (p) => (p.title = 'x'.repeat(121)), /title/],
    ['goal long', (p) => (p.goal = 'x'.repeat(301)), /goal/],
    ['kind', (p) => (p.kind = 'audio'), /kind must/],
    ['createdAt', (p) => (p.createdAt = '2026-12-13'), /createdAt/],
    ['createdAt impossible', (p) => (p.createdAt = '2026-13-45T99:00:00Z'), /createdAt/],
    ['recordedWith', (p) => (p.recordedWith.app = 'Loom'), /recordedWith/],
    ['video missing for kind video', (p) => (p.video = null), /video must be an object/],
    ['video shape', (p) => (p.video = { link: 5, durationMs: 1 }), /video must be null or/],
    ['video for kind steps', (p) => (p.kind = 'steps'), /video must be null/],
    ['startUrl', (p) => (p.startUrl = 'x'.repeat(2049)), /startUrl/],
    ['origins', (p) => (p.origins = [1]), /origins/],
    ['viewport', (p) => (p.viewport.width = 0), /viewport/],
    ['preconditions count', (p) => (p.preconditions = Array.from({ length: 11 }, () => 'x')), /preconditions/],
    ['preconditions length', (p) => (p.preconditions = ['x'.repeat(201)]), /preconditions/],
    ['expectedResult', (p) => (p.expectedResult = 'x'.repeat(301)), /expectedResult/],
    ['steps not array', (p) => (p.steps = {}), /steps must be/],
    ['steps over 300', (p) => (p.steps = Array.from({ length: 301 }, () => ({}))), /steps must be/],
    ['hiddenValues not array', (p) => (p.hiddenValues = null), /hiddenValues must be/],
    ['hiddenValues item', (p) => (p.hiddenValues[0].kind = 'nope'), /hiddenValues\[0\]/],
  ];
  for (const [name, mutate, re] of cases) assert.match(errorsAfter(mutate).join('\n'), re, name);
  assert.equal(validatePattern(null).ok, false);
  assert.equal(validatePattern([]).ok, false);
});

test('1.6 validatePattern: step rules, one failing case each', () => {
  /** @type {[string, (s: any) => void, RegExp][]} */
  const cases = [
    ['index', (s) => (s.index = 5), /index must be 3/],
    ['id', (s) => (s.id = 'x'), /id must/],
    ['action', (s) => (s.action = 'drag'), /action must/],
    ['timestampMs', (s) => (s.timestampMs = -1), /timestampMs/],
    ['videoMs', (s) => (s.videoMs = 1.5), /videoMs/],
    ['page', (s) => (s.page = null), /page must be an object/],
    ['page.url', (s) => (s.page.url = 'x'.repeat(2049)), /page.url/],
    ['page.urlPattern', (s) => (s.page.urlPattern = 5), /urlPattern/],
    ['page.title', (s) => (s.page.title = 5), /page.title/],
    ['after', (s) => (s.after = 5), /after must be an object/],
    ['frame', (s) => (s.frame = 'x'), /frame must be/],
    ['frame item', (s) => (s.frame = [{ url: 1 }]), /frame\[0\]/],
    ['frame selector', (s) => (s.frame = [{ url: 'u', selectors: [{ kind: 'zzz' }] }]), /frame\[0\].selectors\[0\]/],
    ['value long', (s) => (s.value = 'x'.repeat(501)), /value must/],
    ['key', (s) => (s.key = 5), /key must/],
    ['redacted', (s) => (s.redacted = 'yes'), /redacted must/],
    ['redactedKind', (s) => (s.redactedKind = 'nope'), /redactedKind must/],
    ['hidden with value', (s) => (s.redacted = true) && (s.redactedKind = 'password') && (s.value = 'x'), /hidden value needs/],
    ['kind without flag', (s) => (s.redactedKind = 'password'), /redactedKind needs redacted/],
    ['screenshot', (s) => (s.screenshot = 'step-01.png'), /screenshot must be/],
    ['instruction empty', (s) => (s.instruction = ''), /instruction must/],
    ['instruction long', (s) => (s.instruction = 'x'.repeat(301)), /instruction must/],
    ['edited', (s) => (s.edited = 0), /edited must/],
  ];
  for (const [name, mutate, re] of cases) {
    // Step 3 (index 2) is a plain click that has no hidden value.
    assert.match(errorsAfter((p) => mutate(p.steps[2])).join('\n'), re, name);
  }
  assert.match(errorsAfter((p) => (p.steps[0] = 'x')).join('\n'), /steps\[0\] must be an object/);
});

test('1.6 validatePattern: target and selector rules, one failing case each', () => {
  /** @type {[string, (t: any) => void, RegExp][]} */
  const cases = [
    ['target type', (t) => Object.assign(t, { role: '' }), /target.role/],
    ['name long', (t) => (t.name = 'x'.repeat(121)), /name must/],
    ['tag', (t) => (t.tag = ''), /tag/],
    ['text long', (t) => (t.text = 'x'.repeat(81)), /text must/],
    ['label', (t) => (t.label = 4), /label must/],
    ['selectors empty', (t) => (t.selectors = []), /1 to 5/],
    ['selectors six', (t) => (t.selectors = Array.from({ length: 6 }, () => t.selectors[0])), /1 to 5/],
    ['selector kind', (t) => (t.selectors[0].kind = 'zzz'), /selectors\[0\]: kind/],
    ['selector field', (t) => (t.selectors[0].name = ''), /selectors\[0\].name/],
    ['selector matches', (t) => (t.selectors[0].matches = 0), /matches/],
    ['selector nth', (t) => Object.assign(t.selectors[3], { nth: 5 }), /nth/],
    ['text exact', (t) => (t.selectors[3].exact = false), /exact/],
    ['bbox', (t) => (t.bbox.width = 1.5), /bbox/],
    ['inShadowDom', (t) => (t.inShadowDom = 'no'), /inShadowDom/],
  ];
  for (const [name, mutate, re] of cases) {
    assert.match(errorsAfter((p) => mutate(p.steps[4].target)).join('\n'), re, name);
  }
  assert.match(errorsAfter((p) => (p.steps[4].target = 'x')).join('\n'), /target must be null or an object/);
  assert.deepEqual(errorsAfter((p) => (p.steps[4].target = null)), []);
});

test('trims: typing belongs to the part where it was done (T-15)', () => {
  // Typed 7.0 to 9.0 s; the field was left at 14.7 s.
  const steps = [{ id: 'a', action: 'type', timestampMs: 7000, doneMs: 9000, leftMs: 14_700 }, { id: 'b', action: 'click', timestampMs: 14_700 }];
  /** @param {[number, number][]} cuts */
  const editsOf = (cuts) => ({ trimStartMs: 0, trimEndMs: null, cuts: cuts.map(([startMs, endMs]) => ({ startMs, endMs })) });
  /** @param {[number, number][]} cuts */
  const kept = (cuts) => keptSteps({ kind: 'video', edits: editsOf(cuts) }, steps).map((s) => s.id);
  assert.deepEqual(kept([]), ['a', 'b']);
  assert.deepEqual(kept([[6000, 10_000]]), ['b'], 'the typing was cut, although the field was left later');
  assert.deepEqual(kept([[8000, 10_000]]), ['b'], 'its end was cut');
  assert.deepEqual(kept([[14_000, 15_000]]), ['a'], 'only the click was cut');
  assert.deepEqual(kept([[6000, 8000]]), ['a', 'b'], 'its beginning was cut: the video shows the rest');
  const at = (/** @type {[number, number][]} */ cuts) => stepVideoMs(/** @type {any} */ (steps[0]), editsOf(cuts), 20_000);
  assert.equal(at([]), 7000);
  assert.equal(at([[1000, 2000]]), 6000);
  assert.equal(at([[6000, 8000]]), 6000, 'the first moment of it that stays');
  assert.equal(at([[6000, 9000]]), 6000);
});

test('a page opened by Enter after slow typing is still that step\'s page', () => {
  const page = (/** @type {string} */ url) => ({ url, urlPattern: url, title: 'P' });
  const steps = [
    { id: 'a', action: 'type', key: 'Enter', timestampMs: 1000, doneMs: 3000, leftMs: 15_000, page: page('https://a.test/') },
    { id: 'n', action: 'navigate', key: null, timestampMs: 16_000, page: page('https://a.test/next') },
  ];
  assert.deepEqual(patternSteps({ kind: 'steps' }, steps).map((s) => s.id), ['a']);
});

test('a picture taken in a cut part is not in the Pattern; the step stays (T-15)', () => {
  // Typed 7 to 9 s, left (and its picture taken) at 14.7 s.
  const base = { id: 's_a', page: { url: 'https://a.test/', title: 'A' }, target: null, value: 'x', shotFile: 's_a.webp' };
  const typed = { ...base, action: 'type', timestampMs: 7000, doneMs: 9000, leftMs: 14_700, shotMs: 14_700 };
  /** @param {Record<string, any>} step @param {[number, number][]} cuts */
  const shot = (step, cuts, trimStartMs = 0) => {
    const edits = { trimStartMs, trimEndMs: null, cuts: cuts.map(([startMs, endMs]) => ({ startMs, endMs })) };
    const p = buildPattern({ video: { id: 'v_a', kind: 'video', durationMs: 30_000, edits }, steps: [step], title: 't', createdAt: '2026-12-23T00:00:00.000Z', appVersion: '1', browser: 'b', durationMs: 30_000 });
    return p.steps.map((s) => s.screenshot);
  };
  assert.deepEqual(shot(typed, []), ['steps/step-01.webp']);
  assert.deepEqual(shot(typed, [[14_000, 15_000]]), [null]);
  assert.deepEqual(shot(typed, [[14_650, 14_690]]), [null], 'a cut right next to it');
  assert.deepEqual(shot(typed, [[10_000, 12_000]]), ['steps/step-01.webp']);
  // A click whose picture was taken at pointerdown, or reused from the step before, inside the cut.
  const click = { ...base, action: 'click', timestampMs: 5400, doneMs: 5300, shotMs: 4600 };
  assert.deepEqual(shot(click, [[4000, 5000]]), [null]);
  assert.deepEqual(shot(click, [], 5000), [null]);
  // A page that was reported in the cut, although it was stored after it.
  assert.deepEqual(shot({ ...click, action: 'navigate' }, [[5000, 5350]]), []);
  // Recorded by 0.3.0: its picture is of some moment in the 1.5 s before its time.
  const old = { ...base, action: 'click', timestampMs: 14_700 };
  assert.deepEqual(shot(old, [[13_000, 13_500]]), [null], 'cut 1.2 s before the step');
  assert.deepEqual(shot(old, [[13_900, 13_950]]), [null], 'a short cut in between');
  assert.deepEqual(shot(old, [], 14_000), [null], 'the beginning trimmed');
  assert.deepEqual(shot(old, [[11_000, 12_900]]), ['steps/step-01.webp']);
  assert.deepEqual(shot(old, []), ['steps/step-01.webp']);
  assert.deepEqual(shot({ ...base, action: 'type', timestampMs: 14_700 }, [[10_000, 12_000]]), ['steps/step-01.webp']);
});
