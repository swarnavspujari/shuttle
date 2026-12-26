// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { activeCueIndex, attachNarration, hidePrivateText, mapTranscript, searchTranscript, stitchSegments, toPlainText, toVtt, validateTranscript } from '../../../src/lib/transcript.js';

/** @param {number} n @param {number} startMs @param {[number, number, string][]} cues @param {string} [language] */
const seg = (n, startMs, cues, language = 'en') => ({
  n,
  startMs,
  durationMs: 30_000,
  language,
  text: cues.map((c) => c[2]).join(' '),
  cues: cues.map(([s, e, text]) => ({ startMs: s, endMs: e, text })),
});

/**
 * A small WebVTT reader for the test: header, blank line, then cues of "start --> end" and text.
 * @param {string} vtt
 */
function parseVtt(vtt) {
  const [head, ...blocks] = vtt.split('\n\n');
  assert.ok(head?.startsWith('WEBVTT'), 'header');
  return blocks
    .map((b) => b.trim())
    .filter(Boolean)
    .map((block) => {
      const [timing, ...text] = block.split('\n');
      const m = /^(\d{2,}):(\d{2}):(\d{2})\.(\d{3}) --> (\d{2,}):(\d{2}):(\d{2})\.(\d{3})$/.exec(timing ?? '');
      assert.ok(m, `cue timing: ${timing}`);
      const ms = (/** @type {number} */ o) => (Number(m?.[o]) * 3600 + Number(m?.[o + 1]) * 60 + Number(m?.[o + 2])) * 1000 + Number(m?.[o + 3]);
      return { startMs: ms(1), endMs: ms(5), text: text.join('\n') };
    });
}

test('S-10 AC1: stitching two segments keeps the second part at +30 s and the VTT parses', () => {
  const t = stitchSegments(
    [seg(1, 30_000, [[30_000, 34_000, 'Second part.']]), seg(0, 0, [[0, 5000, 'First part.'], [5000, 9000, 'More.']])],
    60_000,
  );
  assert.deepEqual(t.cues.map((c) => c.startMs), [0, 5000, 30_000]);
  assert.equal(t.version, 1);
  assert.equal(t.language, 'en');
  assert.equal(t.durationMs, 60_000);
  const vtt = toVtt(t);
  assert.ok(vtt.startsWith('WEBVTT\n'));
  assert.match(vtt, /00:00:30\.000 --> 00:00:34\.000\nSecond part\./);
  assert.deepEqual(parseVtt(vtt), t.cues);
});

test('contracts 10.6: cue times in a segment are already absolute and are not offset again', () => {
  const t = stitchSegments([seg(2, 60_000, [[61_000, 62_000, 'x']])], 120_000);
  assert.deepEqual(t.cues, [{ startMs: 61_000, endMs: 62_000, text: 'x' }]);
});

test('stitch: empty text and cues past the end are dropped, ends are clamped', () => {
  const t = stitchSegments([seg(0, 0, [[0, 1000, '   '], [1000, 2000, 'keep'], [59_500, 70_000, 'tail'], [60_000, 61_000, 'gone'], [90_000, 95_000, 'gone too']])], 60_000);
  assert.deepEqual(t.cues, [{ startMs: 1000, endMs: 2000, text: 'keep' }, { startMs: 59_500, endMs: 60_000, text: 'tail' }]);
});

test('stitch: a cue with no length gets 0.5 s, overlaps are trimmed to the next start', () => {
  const t = stitchSegments([seg(0, 0, [[1000, 1000, 'a'], [1200, 5000, 'b'], [4000, 6000, 'c']])], 60_000);
  assert.deepEqual(t.cues, [
    { startMs: 1000, endMs: 1200, text: 'a' },
    { startMs: 1200, endMs: 4000, text: 'b' },
    { startMs: 4000, endMs: 6000, text: 'c' },
  ]);
});

test('stitch: one line, no control characters, at most 2000 characters', () => {
  const t = stitchSegments([seg(0, 0, [[0, 1000, 'two\nlines\u202e and\u0000 more'], [1000, 2000, 'x'.repeat(5000)]])], 10_000);
  assert.equal(t.cues[0]?.text, 'two lines and more');
  assert.equal(t.cues[1]?.text.length, 2000);
});

test('stitch: language is the most common one, "und" when none, no segments gives no cues', () => {
  assert.equal(stitchSegments([seg(0, 0, [], 'en'), seg(1, 30_000, [], 'de'), seg(2, 60_000, [], 'de')], 90_000).language, 'de');
  assert.equal(stitchSegments([seg(0, 0, [], '')], 90_000).language, 'und');
  assert.deepEqual(stitchSegments([], 5000), { version: 1, language: 'und', durationMs: 5000, cues: [] });
  assert.equal(stitchSegments([seg(0, 0, [[0, 4000, 'a']])], 0).durationMs, 4000);
});

test('VTT edge cases: no cues, escaping of & < >, cue text never contains "-->"', () => {
  assert.equal(toVtt({ version: 1, language: 'en', durationMs: 0, cues: [] }), 'WEBVTT\n');
  const vtt = toVtt({ version: 1, language: 'en', durationMs: 9000, cues: [{ startMs: 0, endMs: 1000, text: 'a --> b <i>&' }] });
  assert.match(vtt, /a --&gt; b &lt;i&gt;&amp;/);
  assert.equal(parseVtt(vtt).length, 1);
  assert.ok(vtt.endsWith('\n') && !vtt.endsWith('\n\n'));
  assert.match(toVtt({ version: 1, language: 'en', durationMs: 1, cues: [{ startMs: 3_723_456, endMs: 3_724_000, text: 'x' }] }), /01:02:03\.456 --> 01:02:04\.000/);
});

const T = {
  version: /** @type {const} */ (1),
  language: 'en',
  durationMs: 184_000,
  cues: [
    { startMs: 1000, endMs: 2500, text: 'before the trim' },
    { startMs: 5000, endMs: 8000, text: 'kept early' },
    { startMs: 70_500, endMs: 73_500, text: 'inside the cut' },
    { startMs: 68_000, endMs: 76_000, text: 'spans the cut' },
    { startMs: 80_000, endMs: 90_000, text: 'later' },
    { startMs: 179_000, endMs: 181_000, text: 'after the trim' },
  ],
};
const EDITS = { trimStartMs: 3000, trimEndMs: 178_000, cuts: [{ startMs: 70_000, endMs: 74_000 }] };

test('S-10 AC2: mapping through edits drops cues inside a cut and shifts later cues by the cut length', () => {
  const m = mapTranscript(T, EDITS, 184_000);
  assert.deepEqual(m.cues.map((c) => c.text), ['kept early', 'spans the cut', 'later']);
  assert.deepEqual(m.cues[0], { startMs: 2000, endMs: 5000, text: 'kept early' });
  assert.deepEqual(m.cues[1], { startMs: 65_000, endMs: 69_000, text: 'spans the cut' });
  assert.deepEqual(m.cues[2], { startMs: 73_000, endMs: 83_000, text: 'later' });
  assert.equal(m.durationMs, 171_000);
});

test('mapping with no edits changes nothing', () => {
  const m = mapTranscript(T, { trimStartMs: 0, trimEndMs: null, cuts: [] }, 184_000);
  assert.deepEqual(m.cues, T.cues);
  assert.equal(m.durationMs, 184_000);
});

test('S-10 step 5: plain text lines are "[m:ss] text"', () => {
  assert.equal(
    toPlainText({ ...T, cues: [{ startMs: 7000, endMs: 9000, text: 'First, open the R2 page' }, { startMs: 3_661_000, endMs: 3_662_000, text: 'late' }] }),
    '[0:07] First, open the R2 page\n[1:01:01] late',
  );
  assert.equal(toPlainText({ ...T, cues: [] }), '');
});

test('S-10 AC4: search is case-insensitive, finds every match, escapes regex characters', () => {
  const t = { ...T, cues: [{ startMs: 0, endMs: 1, text: 'Make a Bucket, then a bucket.' }, { startMs: 1, endMs: 2, text: 'nothing' }, { startMs: 2, endMs: 3, text: 'price (US$) a+b' }] };
  assert.deepEqual(searchTranscript(t, 'bucket'), [{ cueIndex: 0, start: 7, end: 13 }, { cueIndex: 0, start: 22, end: 28 }]);
  assert.deepEqual(searchTranscript(t, 'US$)'), [{ cueIndex: 2, start: 7, end: 11 }]);
  assert.deepEqual(searchTranscript(t, 'a+b'), [{ cueIndex: 2, start: 12, end: 15 }]);
  assert.deepEqual(searchTranscript(t, '   '), []);
  assert.deepEqual(searchTranscript(t, 'zzz'), []);
});

test('validateTranscript: the same rules as the server (contracts 10.4)', () => {
  assert.deepEqual(validateTranscript(T), { ok: true });
  /** @param {any} mutate */
  const errors = (mutate) => {
    const copy = structuredClone(T);
    mutate(copy);
    const r = validateTranscript(copy);
    return r.ok ? [] : r.errors;
  };
  assert.match(errors((/** @type {any} */ t) => (t.version = 2)).join(), /version/);
  assert.match(errors((/** @type {any} */ t) => (t.language = 'x'.repeat(17))).join(), /language/);
  assert.match(errors((/** @type {any} */ t) => (t.durationMs = 1.5)).join(), /durationMs/);
  assert.match(errors((/** @type {any} */ t) => (t.cues = 'no')).join(), /cues/);
  assert.match(errors((/** @type {any} */ t) => (t.cues[0].endMs = 1)).join(), /cues\[0\]/);
  assert.match(errors((/** @type {any} */ t) => (t.cues[0].text = 'x'.repeat(2001))).join(), /text/);
  assert.match(errors((/** @type {any} */ t) => (t.cues[0] = null)).join(), /cues\[0\]/);
  assert.match(errors((/** @type {any} */ t) => (t.cues = Array.from({ length: 20_001 }, () => ({ startMs: 0, endMs: 1, text: 'x' })))).join(), /more than 20000/);
  assert.equal(validateTranscript([]).ok, false);
  assert.equal(validateTranscript(null).ok, false);
});

test('activeCueIndex: start included, end excluded, gaps give -1', () => {
  const t = { ...T, cues: [{ startMs: 1000, endMs: 2000, text: 'a' }, { startMs: 2000, endMs: 3000, text: 'b' }, { startMs: 5000, endMs: 6000, text: 'c' }] };
  assert.equal(activeCueIndex(t, 0), -1);
  assert.equal(activeCueIndex(t, 1000), 0);
  assert.equal(activeCueIndex(t, 1999), 0);
  assert.equal(activeCueIndex(t, 2000), 1);
  assert.equal(activeCueIndex(t, 3000), -1);
  assert.equal(activeCueIndex(t, 5500), 2);
  assert.equal(activeCueIndex(t, 6000), -1);
  assert.equal(activeCueIndex({ ...t, cues: [] }, 100), -1);
});

// ---- attachNarration (pattern-format 1.2 `said`) ----

/** @param {...number} ms @returns {{ videoMs: number, timestampMs: number }[]} Steps at those video times. */
const stepsAt = (...ms) => ms.map((videoMs) => ({ videoMs, timestampMs: videoMs + 5000 }));
/** @param {[number, string][]} list @returns {import('../../../src/shared/types.js').Cue[]} */
const cuesOf = (list) => list.map(([startMs, text]) => ({ startMs, endMs: startMs + 2000, text }));

test('attachNarration: no transcript or no steps gives nothing', () => {
  assert.deepEqual(attachNarration(stepsAt(1000, 5000), null).said, [null, null]);
  assert.deepEqual(attachNarration(stepsAt(1000), []).said, [null]);
  const none = attachNarration([], cuesOf([[0, 'Hi']]));
  assert.deepEqual(none, { said: [], at: [-1] });
});

test('attachNarration: a cue goes to the first step with cue.startMs <= stepTime + 1000', () => {
  const r = attachNarration(stepsAt(10_000, 20_000), cuesOf([[0, 'Before the first.'], [11_000, 'Just after the first.'], [11_001, 'Between.'], [19_500, 'Right before the second.']]));
  assert.deepEqual(r.said, ['Before the first. Just after the first.', 'Between. Right before the second.']);
  assert.deepEqual(r.at, [0, 0, 1, 1]);
});

test('attachNarration: trailing cues attach to the last step only within 5 s of it', () => {
  const r = attachNarration(stepsAt(10_000, 20_000), cuesOf([[24_000, 'Soon after.'], [25_000, 'Still within.'], [25_001, 'Too late.'], [60_000, 'Much later.']]));
  assert.deepEqual(r.said, [null, 'Soon after. Still within.']);
  assert.deepEqual(r.at, [1, 1, -1, -1]);
});

test('attachNarration: a Pattern without video uses timestampMs and the session clock', () => {
  const steps = [{ videoMs: null, timestampMs: 4000 }, { videoMs: null, timestampMs: 12_000 }];
  const r = attachNarration(steps, cuesOf([[3000, 'Intro.'], [9000, 'Middle.'], [13_500, 'End.']]));
  assert.deepEqual(r.said, ['Intro.', 'Middle. End.']);
  // One step with no video time makes all of them use timestampMs.
  const mixed = attachNarration([{ videoMs: 100, timestampMs: 4000 }, { videoMs: null, timestampMs: 12_000 }], cuesOf([[3000, 'A.']]));
  assert.deepEqual(mixed.said, ['A.', null]);
});

test('attachNarration: the edited transcript after cuts lines up with videoMs (a cut step and a cut cue are gone)', () => {
  // 0-10 s kept, 10-20 s cut, 20-30 s kept: edited time 10-20 s. Original steps at 5 s, 15 s, 25 s;
  // the step in the cut part is not in the Pattern, so only the first and third are listed.
  const edits = { trimStartMs: 0, trimEndMs: null, cuts: [{ startMs: 10_000, endMs: 20_000 }] };
  const t = mapTranscript(
    { version: 1, language: 'en', durationMs: 30_000, cues: cuesOf([[4000, 'One.'], [12_000, 'Said in the cut.'], [24_000, 'Three.']]) },
    edits,
    30_000,
  );
  assert.deepEqual(t.cues.map((c) => c.text), ['One.', 'Three.']);
  const r = attachNarration(stepsAt(5000, 14_000), t.cues);
  assert.deepEqual(r.said, ['One.', 'Three.']);
});

test('attachNarration: each cue is used once, joined with spaces, cut to 600 characters on a word boundary', () => {
  const long = 'Then click the next button and wait for the page to load. '.repeat(15).trim();
  const r = attachNarration(stepsAt(10_000), cuesOf([[0, long], [1000, 'tail words']]));
  const said = r.said[0] ?? '';
  assert.ok(Array.from(said).length <= 600);
  assert.ok(said.endsWith('\u2026') && !said.includes('tail'), said.slice(-12));
  assert.ok(/(load|page|to|the|and|for|wait|click|next|button|Then)\u2026$/.test(said), `whole word before the ellipsis: ${said.slice(-12)}`);
  // 600 characters or fewer: unchanged.
  const exact = 'x'.repeat(598) + ' a';
  assert.equal(Array.from(exact).length, 600);
  assert.equal(attachNarration(stepsAt(10_000), cuesOf([[0, exact]])).said[0], exact);
  // One word longer than the cap is cut mid-word.
  const solid = attachNarration(stepsAt(10_000), cuesOf([[0, 'y'.repeat(700)]])).said[0] ?? '';
  assert.equal(Array.from(solid).length, 600);
  assert.ok(solid.endsWith('\u2026'));
});

test('attachNarration: a spoken email, card number and custom word are hidden like typed ones', () => {
  const steps = stepsAt(10_000);
  const said = (/** @type {string} */ text, /** @type {Record<string, any>} */ o = {}) => attachNarration(steps, cuesOf([[0, text]]), o).said[0];
  assert.equal(said('Send it to jo@example.com please.'), 'Send it to [hidden] please.');
  assert.equal(said('Send it to jo@example.com please.', { hideEmails: false }), 'Send it to jo@example.com please.');
  assert.equal(said('The card is 4242 4242 4242 4242 today.'), 'The card is [hidden] today.');
  assert.equal(said('It is Zebulon Labs.', { words: ['zebulon'] }), '[hidden]');
  assert.equal(said('Nothing private here.'), 'Nothing private here.');
});

test('attachNarration: a card number split between two cues is hidden (the joined text is checked)', () => {
  const r = attachNarration(stepsAt(10_000), cuesOf([[0, 'The card number is 4242 4242'], [500, '4242 4242 and that is all.']]));
  assert.ok(!(r.said[0] ?? '').includes('4242'), r.said[0] ?? '');
  assert.ok((r.said[0] ?? '').includes('[hidden]'));
});

test('attachNarration: a spoken code (4 to 8 digits after code, OTP, PIN, passcode or verification) is hidden', () => {
  const said = (/** @type {string} */ text) => attachNarration(stepsAt(10_000), cuesOf([[0, text]])).said[0];
  assert.equal(said('My code is 482913, type it in.'), 'My code is [hidden], type it in.');
  assert.equal(said('The OTP: 1234'), 'The OTP: [hidden]');
  assert.equal(said('Enter the Verification code 48 29 13 now'), 'Enter the Verification code [hidden] now');
  assert.equal(said('passcode 12345678'), 'passcode [hidden]');
  assert.equal(said('your pin is 0000.'), 'your pin is [hidden].');
  // Not a code: no such word, too few digits, or a longer number.
  assert.equal(said('There are 482913 rows.'), 'There are 482913 rows.');
  assert.equal(said('Press code 12 now'), 'Press code 12 now');
  assert.equal(said('The zip code 123456789012 is long'), 'The zip code 123456789012 is long');
});

test('attachNarration: steps the author moved are matched by their time, not their place in the list', () => {
  // The last step (60 s) was moved to the top of the list.
  const steps = [{ videoMs: 60_000, timestampMs: 60_000 }, { videoMs: 10_000, timestampMs: 10_000 }, { videoMs: 30_000, timestampMs: 30_000 }];
  const r = attachNarration(steps, cuesOf([[2000, 'Early.'], [25_000, 'Middle.'], [59_000, 'Late.'], [63_000, 'After the end.'], [90_000, 'Far.']]));
  assert.deepEqual(r.said, ['Late. After the end.', 'Early.', 'Middle.']);
  assert.deepEqual(r.at, [1, 2, 0, 0, -1]);
});

// ---- spoken emails (narration only) ----

/** @param {string} text @param {Record<string, any>} [o] */
const saidOf = (text, o = {}) => attachNarration(stepsAt(10_000), cuesOf([[0, text]]), o).said[0];

test('attachNarration: an email read out is hidden when emails are hidden', () => {
  for (const [text, want] of [
    ['For help, write to jane at example.com.', 'For help, write to [hidden].'],
    ['For help, write to Jane at Example.com please.', 'For help, write to [hidden] please.'],
    ['Type jane dot doe at example dot com here.', 'Type [hidden] here.'],
    ['It is jane.doe at example.com.', 'It is [hidden].'],
    ['It is jane underscore doe at mail dot example dot co dot uk, then Enter.', 'It is [hidden], then Enter.'],
    ['It is jane22 at sign example.com.', 'It is [hidden].'],
    ['It is jane @ example.com.', 'It is [hidden].'],
    ['Write to support at example.com or info at example.com.', 'Write to [hidden] or [hidden].'],
    // An ordinary word that is joined to another one with "dot" is part of an address.
    ['It is look dot here at example.com.', 'It is [hidden].'],
  ]) {
    assert.equal(saidOf(/** @type {string} */ (text)), want);
    assert.equal(saidOf(/** @type {string} */ (text), { hideEmails: false }), text, 'emails are not hidden: unchanged');
  }
});

test('attachNarration: an email split between two cues of a step is hidden', () => {
  assert.equal(attachNarration(stepsAt(10_000), cuesOf([[0, 'Write to jane at'], [2000, 'example.com now.']])).said[0], 'Write to [hidden] now.');
});

test('attachNarration: ordinary speech with "at" and an address is kept', () => {
  for (const text of [
    'Look at example.com first.',
    'Sign in at example.com.',
    'You find us at example.com.',
    'The page is at example dot com.',
    'I start at example.com and log in at app.example.com.',
    'Create an account at example.com.',
    'We meet at noon. Then we go on.',
    'There is a typo at index.html.',
    'The error is in line 4 at server.js.',
    'It stops at 3.30 today.',
    'Jane is at home. Example dot com is open.',
  ]) assert.equal(saidOf(text), text);
});

test('hidePrivateText: a line break inside a private part does not show it', () => {
  const o = { hideEmails: true, words: ['Project Zebra'] };
  for (const gap of ['\n', '  ', ' \n\n ', '\t']) {
    assert.equal(hidePrivateText(`About Project${gap}Zebra.`, o), '[hidden]');
    assert.ok(!hidePrivateText(`my code is${gap}482913`, o).includes('482913'), JSON.stringify(gap));
    assert.ok(!hidePrivateText(`my code is 482${gap}913`, o).includes('913'));
    assert.ok(!hidePrivateText(`Card 4111 1111${gap}1111 1111 ok`, o).includes('1111'));
  }
  assert.equal(hidePrivateText('x', { words: ['a  b'] }), 'x');
  assert.equal(hidePrivateText('A\nB', { words: ['a  b'] }), '[hidden]');
  for (const mail of ['jane\n@acme.com', 'jane@\nacme.com', 'jane@acme\n.com']) {
    assert.equal(hidePrivateText(`Ask ${mail} now`, o), 'Ask [hidden] now');
    assert.equal(hidePrivateText(`Ask ${mail} now`, { hideEmails: false }), `Ask ${mail} now`);
  }
  assert.equal(hidePrivateText('Line one.\nLine 2 of 3.', o), 'Line one.\nLine 2 of 3.');
});

test('hidePrivateText: a note that was typed is not read as speech', () => {
  assert.equal(hidePrivateText('Write to jane at example.com.'), 'Write to jane at example.com.');
});

// ---- private words split between two steps ----

/** @param {string} a @param {string} b @param {Record<string, any>} [o] Two cues, each on its own step. */
const splitSaid = (a, b, o = {}) => attachNarration(stepsAt(5000, 20_000), cuesOf([[1000, a], [15_000, b]]), o).said;

test('attachNarration: what is split between the cues of two steps is hidden in both', () => {
  assert.deepEqual(splitSaid('My code is', '482913. Then go on.'), ['My code is', '[hidden]. Then go on.']);
  assert.deepEqual(splitSaid('My code is 4829.', '13 and that is it.'), ['My code is [hidden]', '[hidden] and that is it.']);
  assert.deepEqual(splitSaid('The card is 4242 4242.', '4242 4242, okay.'), ['The card is [hidden]', '[hidden], okay.']);
  for (const [a, b, first, second] of /** @type {string[][]} */ ([
    ['Write to jane', 'at example.com now.', 'Write to [hidden]', '[hidden] now.'],
    ['Write to jane at', 'example.com now.', 'Write to [hidden]', '[hidden] now.'],
    ['Write to jane at.', 'example.com now.', 'Write to [hidden]', '[hidden] now.'],
    ['Write to jane dot', 'doe at example dot com now.', 'Write to [hidden]', '[hidden] now.'],
    ['Write to jane at example', 'dot com now.', 'Write to [hidden]', '[hidden] now.'],
  ])) {
    assert.deepEqual(splitSaid(a ?? '', b ?? ''), [first, second]);
    assert.deepEqual(splitSaid(a ?? '', b ?? '', { hideEmails: false }), [a, b]);
  }
  assert.deepEqual(splitSaid('This is Blue.', 'Falcon we start.', { words: ['blue falcon'] }), ['This is [hidden]', '[hidden] we start.']);
  // Nothing private: nothing changes.
  assert.deepEqual(splitSaid('Click Save.', 'At example.com you see 2024 rows.'), ['Click Save.', 'At example.com you see 2024 rows.']);
  assert.deepEqual(splitSaid('There are 12', '34 rows.'), ['There are 12', '34 rows.']);
});

test('attachNarration: a spoken email with other letters, and with a first name', () => {
  assert.equal(saidOf('Write to José at example.com.'), 'Write to [hidden].');
  assert.equal(saidOf('Write to José at example.com.'), 'Write to [hidden].');
  assert.equal(saidOf('Write to jörg dot müller at bücher dot de.'), 'Write to [hidden].');
  assert.equal(saidOf('Write to Jane Doe at example.com.'), 'Write to [hidden].');
  // Nothing tells this name from another word: a first name alone is no address.
  assert.equal(saidOf('Write to jane doe at example.com.'), 'Write to jane [hidden].');
  assert.equal(saidOf('Écoute at example.com.', { hideEmails: false }), 'Écoute at example.com.');
});
