// @ts-check
/**
 * What the author says about the whole recording, at the top of the Steps tab (screens.md 6.5):
 * guide or bug report, a bug report's two texts, the goal, and "Done when".
 */

import { MAX_REPORT_TEXT } from '../lib/pattern.js';
import { cleanLine, stripControl } from '../lib/text.js';
import { db, transcripts, ui } from './deps.js';
import { redactionSettings } from './files.js';
import { button } from './widgets.js';

/** @typedef {import('../shared/types.js').VideoRecord} VideoRecord */

const { h, icon, announce } = ui;
const MAX_LINE = 300;
/** The counter under a bug report's text shows from this many characters on. */
const COUNTER_FROM = 900;

/**
 * A polite live region that warns when a typed text looks private. Only a hint: the text is kept
 * either way.
 * @param {string} noun "note" or "text".
 * @returns {{ el: HTMLElement, update: (value: string) => void }}
 */
export function privateWarning(noun) {
  // It stays in the page, so a screen reader hears the warning appear.
  const el = h('div', { class: 'rv-note-warning', role: 'status', 'aria-live': 'polite' });
  const update = (/** @type {string} */ value) => {
    const looksPrivate = transcripts.hidePrivateText(value, redactionSettings()) !== value;
    if (looksPrivate === el.hasChildNodes()) return;
    el.replaceChildren(
      ...(looksPrivate
        ? [
            h(
              'div',
              { class: 'n-notice n-notice-warn rv-notice' },
              icon('warning'),
              h('p', { class: 'rv-notice-text' }, `This ${noun} may have something private in it, such as a password, a code or an email address. It goes into the Pattern with that part hidden, so check it before you share.`),
            ),
          ]
        : []),
    );
  };
  return { el, update };
}

/**
 * @typedef {Object} DetailsOptions
 * @property {() => VideoRecord} video
 * @property {(saved: VideoRecord|null) => Promise<void>} onChanged Kicks, after `store`.
 * @property {(field: HTMLElement, save: () => void) => void} autosave Saves a typed text after a pause.
 * @property {() => void} onKind Guide or bug report was chosen (and stored).
 */

/**
 * Stores a change with its `patternVersion` in one write, so it is never stored without being seen
 * as not sent, then asks for the jobs.
 * @param {Pick<DetailsOptions, 'video'|'onChanged'>} o
 * @param {(rec: VideoRecord) => Partial<VideoRecord>} change From the stored record: another tab may
 *   have changed it since this page opened.
 * @returns {Promise<void>}
 */
async function store(o, change) {
  await o.onChanged(await db.updateVideo(o.video().id, (rec) => ({ ...rec, ...change(rec), patternVersion: rec.patternVersion + 1 })));
}

/**
 * @param {DetailsOptions} o
 * @returns {{ el: HTMLElement, refresh: (automatic: string) => void }} `refresh` gets the automatic
 *   "Done when" of the steps as they are now ('' without steps: the field is then hidden).
 */
export function createDetails(o) {
  // What is stored, or about to be: `o.video()` follows only once the write is done.
  const now = {
    on: o.video().bugReport?.on === true,
    expected: o.video().bugReport?.expected ?? '',
    actual: o.video().bugReport?.actual ?? '',
  };
  let doneWhen = o.video().doneWhen ?? '';
  let automatic = '';

  /** @param {Partial<typeof now>} change Only the changed field. */
  const saveReport = (change) =>
    store(o, (rec) => ({ bugReport: { on: false, expected: '', actual: '', ...rec.bugReport, ...change } }));

  // Guide or bug report --------------------------------------------------------------------------
  const seg = h('div', { class: 'n-seg rv-kind', role: 'radiogroup', 'aria-labelledby': 'rv-kind-label' });
  const kinds = [{ bug: false, label: 'Guide' }, { bug: true, label: 'Bug report' }].map(({ bug, label }) => {
    const b = h('button', { type: 'button', role: 'radio' }, label);
    b.addEventListener('click', () => void choose(bug));
    seg.append(b);
    return { bug, b };
  });
  seg.addEventListener('keydown', (e) => {
    if (!['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp'].includes(e.key)) return;
    e.preventDefault();
    // Two choices: every arrow goes to the other one.
    const other = kinds.find((k) => k.bug !== now.on);
    other?.b.focus();
    other?.b.click();
  });
  const choose = async (/** @type {boolean} */ bug) => {
    if (bug === now.on) return;
    now.on = bug;
    show();
    await saveReport({ on: bug });
    announce(bug ? 'Saved as a bug report' : 'Saved as a guide');
    o.onKind();
  };

  // The two texts of a bug report -------------------------------------------------------------------
  /** @type {(() => void)[]} */
  const warnings = [];
  /** @param {'expected'|'actual'} field @param {string} label */
  const reportText = (field, label) => {
    const id = `rv-${field}`;
    const area = /** @type {HTMLTextAreaElement} */ (
      h('textarea', { class: 'n-input rv-note', id, maxlength: String(MAX_REPORT_TEXT), rows: '2', 'aria-describedby': `rv-report-hint ${id}-count` })
    );
    area.value = now[field];
    const counter = h('p', { class: 'n-hint rv-report-count', id: `${id}-count`, 'aria-live': 'off' });
    const warning = privateWarning('text');
    const update = () => {
      const n = Array.from(area.value).length;
      counter.hidden = n < COUNTER_FROM;
      counter.textContent = `${n} of ${MAX_REPORT_TEXT} characters`;
      warning.update(area.value);
    };
    const save = async () => {
      const text = stripControl(area.value).trim();
      if (text === now[field]) return;
      now[field] = text;
      await saveReport({ [field]: text });
      announce('Saved');
    };
    area.addEventListener('input', update);
    area.addEventListener('blur', () => void save());
    o.autosave(area, () => void save());
    area.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      area.value = now[field];
      update();
      area.blur();
    });
    warnings.push(update);
    update();
    return h('div', { class: 'n-field' }, h('label', { class: 'n-label', for: id }, label), area, counter, warning.el);
  };
  const report = h(
    'div',
    { class: 'rv-report' },
    reportText('expected', 'What I expected'),
    reportText('actual', 'What happened instead'),
    h('p', { class: 'n-hint', id: 'rv-report-hint' }, 'Shown first on your link and in Copy for AI. An empty one is left out.'),
  );

  // Done when --------------------------------------------------------------------------------------
  const done = /** @type {HTMLTextAreaElement} */ (
    h('textarea', { class: 'n-input rv-note', id: 'rv-done', maxlength: String(MAX_LINE), rows: '2', 'aria-describedby': 'rv-done-hint' })
  );
  const doneHint = h('p', { class: 'n-hint', id: 'rv-done-hint' });
  const doneWarning = privateWarning('text');
  const doneAuto = button({ label: 'Use automatic text', variant: 'quiet', size: 'sm', className: 'rv-done-auto', onClick: () => void useAutomatic() });
  /** The automatic text that the field was given: leaving it as it is writes nothing. */
  let shown = '';
  const showDone = () => {
    shown = automatic;
    done.value = doneWhen || automatic;
    doneState();
  };
  const doneState = () => {
    doneAuto.hidden = doneWhen === '';
    doneHint.textContent = doneWhen === '' ? 'Written from the last step. Type to use your own text.' : 'Your own text. It does not change with the steps.';
    // The automatic text is the recorded page's name and address: nothing the author typed.
    doneWarning.update(doneWhen === '' && done.value === shown ? '' : done.value);
  };
  /** @param {boolean} typing Still in the field: its text stays as it is. */
  const saveDone = async (typing) => {
    const text = cleanLine(done.value, MAX_LINE);
    const next = text === shown ? '' : text;
    const changed = next !== doneWhen;
    doneWhen = next;
    if (typing) doneState();
    else showDone();
    if (!changed) return;
    await store(o, () => ({ doneWhen: next }));
    announce(next === '' ? 'Done when uses the automatic text' : 'Done when saved');
  };
  const useAutomatic = async () => {
    done.value = '';
    // The button goes away: the field takes the focus.
    done.focus();
    await saveDone(false);
  };
  done.addEventListener('input', doneState);
  done.addEventListener('blur', () => void saveDone(false));
  o.autosave(done, () => void saveDone(true));
  done.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      done.blur();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      showDone();
      done.blur();
    }
  });
  const doneField = h(
    'div',
    { class: 'n-field' },
    h('label', { class: 'n-label', for: 'rv-done' }, 'Done when'),
    done,
    h('div', { class: 'rv-done-foot' }, doneHint, doneAuto),
    doneWarning.el,
  );

  const goal = goalField(o);
  const goalInput = /** @type {HTMLInputElement} */ (goal.querySelector('input'));
  const goalHint = /** @type {HTMLElement} */ (goal.querySelector('.n-hint'));
  const goalText = { placeholder: goalInput.placeholder, hint: goalHint.textContent };

  const show = () => {
    // A bug report's own texts come first, and its steps are not a how-to.
    goalInput.placeholder = now.on ? 'What were you trying to do?' : goalText.placeholder;
    goalHint.textContent = now.on ? 'What the steps were for. Leave it empty to use the title.' : goalText.hint;
    for (const { bug, b } of kinds) {
      b.setAttribute('aria-checked', String(bug === now.on));
      b.tabIndex = bug === now.on ? 0 : -1;
    }
    report.hidden = !now.on;
    // Where a bug report's steps end is the bug, so it has no "Done when".
    doneField.hidden = now.on || automatic === '';
  };
  show();

  return {
    el: h(
      'div',
      { class: 'rv-details' },
      h('div', { class: 'n-field' }, h('p', { class: 'n-label rv-kind-label', id: 'rv-kind-label' }, 'This recording is a'), h('div', {}, seg)),
      report,
      goal,
      doneField,
    ),
    refresh(text) {
      automatic = text;
      for (const update of warnings) update();
      if (document.activeElement !== done) showDone();
      show();
    },
  };
}

/**
 * The one-line "Goal" at the top of the Steps tab: what the video shows how to do. It is the
 * Pattern's `goal` (pattern.json, pattern.md, Copy for AI); empty means the title. Saved on blur or
 * Enter like the title, then the Pattern is bumped and sent again (`onChanged`).
 * @param {Pick<DetailsOptions, 'video'|'onChanged'>} o
 * @returns {HTMLElement}
 */
function goalField(o) {
  const input = /** @type {HTMLInputElement} */ (
    h('input', {
      class: 'n-input rv-goal-input',
      id: 'rv-goal',
      type: 'text',
      maxlength: '300',
      placeholder: 'What does this show how to do?',
      'aria-describedby': 'rv-goal-hint',
    })
  );
  input.value = o.video().goal ?? '';
  const save = async () => {
    const next = input.value.replace(/\s+/g, ' ').trim().slice(0, 300);
    input.value = next;
    if (next === (o.video().goal ?? '')) return;
    await store(o, () => ({ goal: next }));
    announce('Goal saved');
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      input.blur();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      input.value = o.video().goal ?? '';
      input.blur();
    }
  });
  input.addEventListener('blur', () => void save());
  return h(
    'div',
    { class: 'n-field rv-goal' },
    h('label', { class: 'n-label', for: 'rv-goal' }, 'Goal'),
    input,
    h('p', { class: 'n-hint', id: 'rv-goal-hint' }, 'Shown first in the Pattern and in Copy for AI. Leave it empty to use the title.'),
  );
}
