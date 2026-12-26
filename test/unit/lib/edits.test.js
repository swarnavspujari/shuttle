// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as editsLib from '../../../src/lib/edits.js';
import {
  addCut, canRedo, canUndo, createHistory, EMPTY_EDITS, editedDuration, hasChanges, hasCuts, keptRanges, mapSpanToEdited,
  normalizeEdits, pushHistory, redo, removeCut, setTrimEnd, setTrimStart, toEdited, toOriginal, undo,
} from '../../../src/lib/edits.js';
import { UNDO_LIMIT } from '../../../src/shared/constants.js';
import { formatDuration } from '../../../src/lib/time.js';

const D = 184_000;
/** S-06 AC1: trims 3 000 / 178 000 ms and a cut 70 000-74 000 ms. */
const AC1 = { trimStartMs: 3000, trimEndMs: 178_000, cuts: [{ startMs: 70_000, endMs: 74_000 }] };

test('S-06 AC1: kept ranges and edited duration of the worked edit list', () => {
  assert.deepEqual(keptRanges(AC1, D), [
    { startMs: 3000, endMs: 70_000 },
    { startMs: 74_000, endMs: 178_000 },
  ]);
  assert.equal(editedDuration(AC1, D), 171_000);
});

test('S-06 AC2: the readout "3:04 -> 2:51" comes from formatDuration of both lengths', () => {
  assert.equal(`${formatDuration(D)} \u2192 ${formatDuration(editedDuration(AC1, D))}`, '3:04 \u2192 2:51');
});

test('S-06 AC3: undo restores "3:04 -> 2:55", redo returns "3:04 -> 2:51"', () => {
  const trims = setTrimEnd(setTrimStart(EMPTY_EDITS, 3000, D), 178_000, D);
  let h = createHistory(EMPTY_EDITS);
  h = pushHistory(h, trims);
  h = pushHistory(h, addCut(trims, { startMs: 70_000, endMs: 74_000 }, D));
  assert.equal(formatDuration(editedDuration(h.present, D)), '2:51');
  h = undo(h);
  assert.equal(`${formatDuration(D)} \u2192 ${formatDuration(editedDuration(h.present, D))}`, '3:04 \u2192 2:55');
  assert.equal(canRedo(h), true);
  h = redo(h);
  assert.equal(formatDuration(editedDuration(h.present, D)), '2:51');
  assert.equal(canRedo(h), false);
});

test('no edits: one range, same duration, nothing changed', () => {
  assert.deepEqual(keptRanges(EMPTY_EDITS, D), [{ startMs: 0, endMs: D }]);
  assert.equal(editedDuration(EMPTY_EDITS, D), D);
  assert.equal(hasChanges(EMPTY_EDITS), false);
  assert.equal(hasCuts(EMPTY_EDITS), false);
  assert.equal(hasChanges(undefined), false);
  assert.equal(hasChanges(AC1), true);
  assert.equal(hasCuts({ trimStartMs: 0, trimEndMs: 100_000, cuts: [] }), true);
  assert.equal(hasCuts({ trimStartMs: 0, trimEndMs: null, cuts: [{ startMs: 1, endMs: 2 }] }), true);
});

test('normalizeEdits: sorted, merged, clamped, whole milliseconds (contracts 9.4)', () => {
  const n = normalizeEdits(
    { trimStartMs: 1000.4, trimEndMs: 200_000, cuts: [
      { startMs: 50_000, endMs: 60_000 }, { startMs: 10_000, endMs: 20_000 }, { startMs: 55_000, endMs: 70_000 },
      { startMs: 70_000, endMs: 71_000 }, { startMs: 500, endMs: 900 }, { startMs: 80_000, endMs: 80_000 },
    ] },
    D,
  );
  assert.deepEqual(n, { trimStartMs: 1000, trimEndMs: null, cuts: [{ startMs: 10_000, endMs: 20_000 }, { startMs: 50_000, endMs: 71_000 }] });
});

test('normalizeEdits: keeps at least 1 s: trims cannot cross, cuts that would leave less are dropped', () => {
  assert.deepEqual(normalizeEdits({ trimStartMs: 500_000, trimEndMs: 1, cuts: [] }, D), { trimStartMs: 183_000, trimEndMs: null, cuts: [] });
  assert.deepEqual(normalizeEdits({ trimStartMs: 10_000, trimEndMs: 10_200, cuts: [] }, D), { trimStartMs: 10_000, trimEndMs: 11_000, cuts: [] });
  const n = normalizeEdits({ trimStartMs: 0, trimEndMs: null, cuts: [{ startMs: 0, endMs: 100_000 }, { startMs: 100_500, endMs: D }] }, D);
  assert.deepEqual(n.cuts, [{ startMs: 0, endMs: 100_000 }]);
  assert.equal(editedDuration(n, D), 84_000);
  assert.deepEqual(normalizeEdits(null, D), EMPTY_EDITS);
  assert.deepEqual(normalizeEdits({ trimStartMs: Number.NaN, trimEndMs: null, cuts: [] }, D), EMPTY_EDITS);
  assert.deepEqual(normalizeEdits({ trimStartMs: 5, trimEndMs: 5, cuts: [] }, 400), { trimStartMs: 0, trimEndMs: null, cuts: [] });
});

test('toEdited: original to edited time, null inside a cut or outside the trim', () => {
  assert.equal(toEdited(5000, AC1, D), 2000);
  assert.equal(toEdited(3000, AC1, D), 0);
  assert.equal(toEdited(69_999, AC1, D), 66_999);
  assert.equal(toEdited(70_000, AC1, D), null);
  assert.equal(toEdited(72_000, AC1, D), null);
  assert.equal(toEdited(74_000, AC1, D), 67_000);
  assert.equal(toEdited(178_000, AC1, D), 171_000);
  assert.equal(toEdited(2999, AC1, D), null);
  assert.equal(toEdited(178_001, AC1, D), null);
  assert.equal(toEdited(1234, EMPTY_EDITS, D), 1234);
});

test('toOriginal: edited to original time, the inverse of toEdited', () => {
  assert.equal(toOriginal(0, AC1, D), 3000);
  assert.equal(toOriginal(2000, AC1, D), 5000);
  assert.equal(toOriginal(66_999, AC1, D), 69_999);
  assert.equal(toOriginal(67_000, AC1, D), 74_000);
  assert.equal(toOriginal(999_999, AC1, D), 178_000);
  assert.equal(toOriginal(-5, AC1, D), 3000);
  for (const t of [0, 1, 66_999, 67_000, 100_000, 171_000]) {
    const original = toOriginal(t, AC1, D);
    assert.equal(toEdited(original, AC1, D), t);
  }
});

test('mapSpanToEdited: the part of a span that stays, joined', () => {
  assert.deepEqual(mapSpanToEdited(10_000, 20_000, AC1, D), { startMs: 7000, endMs: 17_000 });
  assert.equal(mapSpanToEdited(70_500, 73_500, AC1, D), null);
  assert.deepEqual(mapSpanToEdited(68_000, 76_000, AC1, D), { startMs: 65_000, endMs: 69_000 });
  assert.deepEqual(mapSpanToEdited(60_000, 80_000, AC1, D), { startMs: 57_000, endMs: 73_000 });
  assert.deepEqual(mapSpanToEdited(1000, 5000, AC1, D), { startMs: 0, endMs: 2000 });
  assert.equal(mapSpanToEdited(179_000, 180_000, AC1, D), null);
});

test('setTrimStart, setTrimEnd, addCut, removeCut', () => {
  const a = setTrimStart(EMPTY_EDITS, 3000, D);
  assert.deepEqual(a, { trimStartMs: 3000, trimEndMs: null, cuts: [] });
  const b = setTrimEnd(a, 178_000, D);
  assert.equal(b.trimEndMs, 178_000);
  assert.equal(setTrimEnd(b, D, D).trimEndMs, null);
  const c = addCut(b, { startMs: 70_000, endMs: 74_000 }, D);
  assert.deepEqual(c, AC1);
  const merged = addCut(c, { startMs: 73_000, endMs: 80_000 }, D);
  assert.deepEqual(merged.cuts, [{ startMs: 70_000, endMs: 80_000 }]);
  assert.deepEqual(removeCut(c, 0).cuts, []);
  assert.deepEqual(removeCut(c, 5).cuts, c.cuts);
});

test('addCut: a cut that would leave under 1 s is refused (contracts 9.4)', () => {
  assert.deepEqual(addCut(EMPTY_EDITS, { startMs: 0, endMs: D }, D), EMPTY_EDITS);
  assert.deepEqual(addCut(EMPTY_EDITS, { startMs: 0, endMs: D - 500 }, D), EMPTY_EDITS);
  assert.equal(addCut(EMPTY_EDITS, { startMs: 0, endMs: D - 1000 }, D).cuts.length, 1);
});

test('history: immutable, equal pushes ignored, redo cleared by a new edit, capped at UNDO_LIMIT', () => {
  const h0 = createHistory(EMPTY_EDITS);
  assert.equal(canUndo(h0), false);
  assert.equal(undo(h0), h0);
  assert.equal(redo(h0), h0);
  const e1 = setTrimStart(EMPTY_EDITS, 1000, D);
  const h1 = pushHistory(h0, e1);
  assert.equal(pushHistory(h1, { ...e1, cuts: [] }), h1);
  assert.equal(h0.past.length, 0);
  const h2 = undo(h1);
  assert.equal(h2.present, EMPTY_EDITS);
  assert.equal(canRedo(h2), true);
  const h3 = pushHistory(h2, setTrimStart(EMPTY_EDITS, 2000, D));
  assert.equal(canRedo(h3), false);

  let h = createHistory(EMPTY_EDITS);
  for (let i = 1; i <= UNDO_LIMIT + 10; i++) h = pushHistory(h, setTrimStart(EMPTY_EDITS, i * 100, D));
  assert.equal(h.past.length, UNDO_LIMIT);
  let steps = 0;
  while (canUndo(h)) {
    h = undo(h);
    steps++;
  }
  assert.equal(steps, UNDO_LIMIT);
  assert.equal(pushHistory(createHistory(AC1), { ...AC1, cuts: [{ startMs: 70_000, endMs: 75_000 }] }).past.length, 1);
});

test('finalIsCurrent: the newest edits, or no edits and the tidied file', () => {
  const none = { trimStartMs: 0, trimEndMs: null, cuts: [] };
  const trim = { ...none, trimStartMs: 1000 };
  /** @param {any} edits @param {number} editsVersion @param {number} finalEditsVersion */
  const is = (edits, editsVersion, finalEditsVersion) => editsLib.finalIsCurrent({ edits, editsVersion, finalEditsVersion });
  assert.equal(is(none, 0, 0), true);
  assert.equal(is(none, 0, -1), false);
  assert.equal(is(trim, 1, 0), false);
  assert.equal(is(trim, 1, 1), true);
  assert.equal(is(none, 2, 0), true, 'a trim that was undone');
  assert.equal(is(none, 2, 1), false, 'undone, but the file is still the trimmed one');
});
