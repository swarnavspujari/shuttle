// @ts-check
/**
 * The Steps tab, the Pattern editor (screens.md 6.5, S-14): step cards, expand one, edit the
 * instruction, reorder (drag, Alt+arrows, menu), delete with an 8 s undo, hide more of a
 * screenshot, Copy for AI and Save Pattern.
 */

import { db, edits, instructions, opfs, time, ui } from './deps.js';
import { aiStepCount, copiedForAiText, savePatternFolder, textForAi } from './files.js';
import { blurAreas, openHideDialog } from './hide-dialog.js';
import { openLightbox } from './lightbox.js';
import { hostOf, moveItem, shortUrl } from './pure.js';
import { button, emptyState, iconButton, withTooltip } from './widgets.js';

/** @typedef {import('../shared/types.js').VideoRecord} VideoRecord */
/** @typedef {import('../shared/types.js').StepRecord} StepRecord */
/** @typedef {import('../shared/types.js').Transcript} Transcript */

const { h, icon, announce } = ui;
const UNDO_MS = 8000;

/**
 * @typedef {Object} StepsTabOptions
 * @property {() => VideoRecord} video
 * @property {() => Transcript|null} transcript In edited time.
 * @property {((originalMs: number) => void)|null} seek Null for steps-only videos.
 * @property {() => Promise<void>} onChanged After a stored change: bump the Pattern and kick.
 * @property {(shot: { url: string, alt: string }|null) => void} [onExpandedShot] Steps-only.
 * @property {(n: number) => void} onCount
 */

/** @param {StepsTabOptions} o */
export function createStepsTab(o) {
  const videoId = o.video().id;
  /** @type {StepRecord[]} */
  let steps = [];
  /** @type {string|null} */
  let expandedId = null;
  /** @type {Map<string, string>} */
  const shots = new Map();
  /** @type {{ step: StepRecord, index: number, timer: number } | null} */
  let lastDeleted = null;

  const headerText = h('p', { class: 'rv-pattern-head n-caption n-muted' }, '');
  const aiBtn = button({ label: 'Copy for AI', icon: 'ai', variant: 'primary', onClick: () => void copyForAi() });
  const saveBtn = button({ label: 'Save Pattern', icon: 'folder', onClick: () => void savePatternFolder(o.video()) });
  withTooltip(aiBtn, 'Copy for AI');
  const list = h('ol', { class: 'n-steps rv-steps', role: 'list', 'aria-label': 'Steps' });
  const body = h('div', { class: 'rv-steps-body' });
  const el = h('div', { class: 'rv-steps-tab' }, goalField(o), headerText, h('div', { class: 'rv-pattern-actions' }, aiBtn, saveBtn), body);

  const copyForAi = async () => {
    if (aiBtn.getAttribute('aria-disabled') === 'true') return;
    const transcript = o.transcript();
    const text = textForAi(o.video(), steps, transcript);
    const ok = await ui.copyText(text);
    if (!ok) {
      ui.showToast("Couldn't copy. Click the page, then try again.");
      return;
    }
    const message = copiedForAiText(aiStepCount(o.video(), steps), !!transcript && transcript.cues.length > 0);
    if (message) ui.showToast(message);
  };

  /** @param {StepRecord} step @returns {Promise<string|null>} */
  const shotUrl = async (step) => {
    if (!step.shotFile) return null;
    const cached = shots.get(step.id);
    if (cached) return cached;
    const file = await opfs.getFile(videoId, `steps/${step.shotFile}`);
    if (!file) return null;
    const url = URL.createObjectURL(file);
    shots.set(step.id, url);
    return url;
  };

  /** @param {StepRecord} step @returns {string} */
  const stepTime = (step) => {
    const v = o.video();
    const ts = /** @type {any} */ (step).timestampMs;
    if (v.kind !== 'video' || typeof ts !== 'number') return '';
    const edited = edits.toEdited(ts, v.edits, v.durationMs);
    return edited === null ? 'cut' : time.formatDuration(edited);
  };

  /** Writes the new order 1..n for every step whose position changed. */
  const saveOrder = async () => {
    for (const [i, step] of steps.entries()) {
      if (step.order !== i + 1) {
        step.order = i + 1;
        await db.updateStep(step.id, (s) => ({ ...s, order: i + 1 }));
      }
    }
    await o.onChanged();
  };

  /** @param {number} from @param {number} to @param {boolean} [viaKeyboard] */
  const move = async (from, to, viaKeyboard = true) => {
    if (to < 0 || to >= steps.length || from === to) return;
    steps = moveItem(steps, from, to);
    await render();
    announce(`Step ${from + 1} moved to position ${to + 1}`);
    if (viaKeyboard) focusCard(to);
    await saveOrder();
  };

  /** @param {number} index */
  const focusCard = (index) => {
    const card = list.children[index];
    /** @type {HTMLElement|null} */ (card?.querySelector('.rv-step-toggle') ?? null)?.focus();
  };

  /**
   * A deleted step after its undo time: its row (value, address, selectors) and its picture are
   * removed for good (T-15). The next publish takes it off the server.
   * @param {StepRecord} step
   */
  const purge = async (step) => {
    const url = shots.get(step.id);
    if (url) URL.revokeObjectURL(url);
    shots.delete(step.id);
    await db.deleteStep(step.id);
    if (step.shotFile) await opfs.deleteFile(videoId, `steps/${step.shotFile}`).catch(() => undefined);
  };

  /** @param {number} index */
  const remove = async (index) => {
    const step = steps[index];
    if (!step) return;
    // Only the last delete can be undone: the one before is removed for good now.
    if (lastDeleted) {
      clearTimeout(lastDeleted.timer);
      void purge(lastDeleted.step);
    }
    steps = steps.filter((s) => s.id !== step.id);
    await db.updateStep(step.id, (s) => ({ ...s, deleted: true, deletedAt: Date.now() }));
    const timer = window.setTimeout(() => {
      lastDeleted = null;
      void purge(step);
      void render();
    }, UNDO_MS);
    lastDeleted = { step, index, timer };
    await render();
    announce(`Step ${index + 1} deleted.`);
    /** @type {HTMLElement|null} */ (list.querySelector('.rv-step-undo .n-btn'))?.focus();
    await saveOrder();
  };

  const undoDelete = async () => {
    if (!lastDeleted) return;
    const { step, index, timer } = lastDeleted;
    clearTimeout(timer);
    lastDeleted = null;
    steps.splice(index, 0, { ...step, deleted: false });
    await db.updateStep(step.id, (s) => {
      const { deletedAt: _when, ...rest } = s;
      return { ...rest, deleted: false };
    });
    await render();
    announce(`Step ${index + 1} is back.`);
    focusCard(index);
    await saveOrder();
  };

  /** @param {number} index @param {HTMLElement} from */
  const hideMore = async (index, from) => {
    const step = steps[index];
    if (!step?.shotFile) return;
    const file = await opfs.getFile(videoId, `steps/${step.shotFile}`);
    if (!file) return;
    const rects = await openHideDialog({ image: file, returnFocus: from });
    if (!rects) return;
    try {
      const bitmap = await createImageBitmap(file);
      const blob = await blurAreas(bitmap, rects);
      bitmap.close();
      await opfs.writeFile(videoId, `steps/${step.shotFile}`, blob);
      const old = shots.get(step.id);
      if (old) URL.revokeObjectURL(old);
      shots.delete(step.id);
      await render();
      ui.showToast('Areas hidden');
      await o.onChanged();
    } catch {
      ui.showToast("Couldn't change the screenshot. Try again.");
    }
  };

  /** @param {number} index @param {string} value @param {HTMLTextAreaElement} field */
  const saveInstruction = async (index, value, field) => {
    const step = steps[index];
    if (!step) return;
    const text = value.trim();
    const instruction = /** @type {any} */ (step).instruction;
    if (text === instruction) return;
    if (!text) {
      const auto = instructions.writeInstruction(step);
      Object.assign(step, { instruction: auto, edited: false });
      field.value = auto;
      await db.updateStep(step.id, (s) => ({ ...s, instruction: auto, edited: false }));
      announce("Instruction can't be empty, so it was put back");
    } else {
      Object.assign(step, { instruction: text, edited: true });
      await db.updateStep(step.id, (s) => ({ ...s, instruction: text, edited: true }));
      announce('Saved');
    }
    const title = field.closest('.n-step')?.querySelector('.rv-step-title');
    if (title) title.textContent = /** @type {any} */ (step).instruction;
    await o.onChanged();
  };

  /**
   * @param {StepRecord} step
   * @param {number} i
   * @returns {Promise<HTMLElement>}
   */
  const card = async (step, i) => {
    const s = /** @type {any} */ (step);
    const n = i + 1;
    const expanded = expandedId === step.id;
    const url = await shotUrl(step);
    const toggle = h(
      'button',
      { type: 'button', class: 'rv-step-toggle', 'aria-expanded': String(expanded) },
      h('span', { class: 'n-vh' }, `Step ${n}: `),
      h('span', { class: 'rv-step-title n-step-title' }, s.instruction ?? ''),
    );
    toggle.addEventListener('click', () => {
      expandedId = expanded ? null : step.id;
      if (!expanded && o.seek && typeof s.timestampMs === 'number') o.seek(s.timestampMs);
      void render().then(() => focusCard(i));
    });
    const grip = h(
      'button',
      { type: 'button', class: 'rv-grip', 'aria-label': `Drag to reorder step ${n}` },
      icon('grip', { size: 16 }),
    );
    withTooltip(grip, `Drag to reorder step ${n}`);
    dragToReorder(grip, i);
    const moreBtn = iconButton({
      icon: 'more',
      label: `More actions for step ${n}`,
      size: 'sm',
      onClick: () =>
        ui.openMenu(moreBtn, [
          { label: 'Move up', icon: 'chevron-down', onSelect: () => void move(i, i - 1), disabled: i === 0 },
          { label: 'Move down', icon: 'chevron-down', onSelect: () => void move(i, i + 1), disabled: i === steps.length - 1 },
          { label: 'Hide more of the screenshot', icon: 'eye-off', onSelect: () => void hideMore(i, moreBtn), disabled: !step.shotFile },
          { label: 'Delete step', icon: 'trash', danger: true, onSelect: () => void remove(i) },
        ]),
    });
    const when = stepTime(step);
    const page = s.page?.url ?? '';
    const meta = h(
      'div',
      { class: 'n-step-meta' },
      page ? h('span', { class: 'rv-step-url n-caption n-muted', title: page }, shortUrl(page)) : null,
      when === 'cut'
        ? h('span', { class: 'n-badge n-badge-warn' }, 'cut')
        : when
          ? h('span', { class: 'n-badge n-mono' }, when)
          : null,
      s.redacted ? hiddenBadge() : null,
      // No picture: the tab was not in front, or the page was too big to blur in time.
      !step.shotFile ? h('span', { class: 'n-badge rv-no-picture', title: 'Shuttle takes a picture only of the recorded tab while it is in front.' }, 'No picture') : null,
    );
    const head = h(
      'div',
      { class: 'rv-step-head' },
      grip,
      h('div', { class: 'rv-step-main' }, toggle, meta),
      moreBtn,
    );
    // The picture sits under the whole instruction, as wide as the card. Click or Enter enlarges it.
    // (Steps-only, open: the big picture is in the left column instead.)
    const picture = url && !(expanded && o.onExpandedShot) ? shotButton(url, s.instruction ?? '', n) : null;
    /** @type {HTMLElement[]} */
    const detail = [];
    if (expanded) {
      // Steps-only: the screenshot shows large in the left column.
      if (url && o.onExpandedShot) o.onExpandedShot({ url, alt: s.instruction ?? '' });
      const fieldId = `instr-${step.id}`;
      const area = /** @type {HTMLTextAreaElement} */ (
        h('textarea', { class: 'n-input rv-instr', id: fieldId, maxlength: '300', rows: '2' })
      );
      area.value = s.instruction ?? '';
      area.addEventListener('blur', () => void saveInstruction(i, area.value, area));
      area.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
          area.value = s.instruction ?? '';
          area.blur();
        }
      });
      detail.push(
        h('div', { class: 'n-field' }, h('label', { class: 'n-label', for: fieldId }, 'Instruction'), area),
        h('dl', { class: 'rv-step-facts' },
          h('dt', { class: 'n-caption n-muted' }, 'Page'),
          h('dd', { class: 'rv-selectable' }, page),
          s.target?.name
            ? h('dt', { class: 'n-caption n-muted' }, 'What was clicked')
            : null,
          s.target?.name
            ? h('dd', {}, `the "${s.target.name}" ${instructions.kindWord(s.target.role ?? '')}`.trim())
            : null,
        ),
        h(
          'div',
          { class: 'rv-step-actions' },
          button({ label: 'Move up', icon: 'chevron-down', variant: 'quiet', size: 'sm', className: 'rv-up', onClick: () => void move(i, i - 1) }),
          button({ label: 'Move down', icon: 'chevron-down', variant: 'quiet', size: 'sm', onClick: () => void move(i, i + 1) }),
          step.shotFile
            ? button({ label: 'Hide more', icon: 'eye-off', variant: 'quiet', size: 'sm', onClick: (e) => void hideMore(i, /** @type {HTMLElement} */ (e.currentTarget)) })
            : null,
          button({ label: 'Delete', icon: 'trash', variant: 'quiet', size: 'sm', className: 'rv-danger-text', onClick: () => void remove(i) }),
        ),
      );
    }
    const li = h(
      'li',
      { class: `n-step rv-step${expanded ? ' rv-step-open' : ''}`, 'aria-current': expanded ? 'true' : null, 'data-step-id': step.id },
      h('div', { class: 'n-step-body' }, head, picture, ...detail),
    );
    li.addEventListener('keydown', (e) => {
      if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
      if (e.target instanceof HTMLTextAreaElement) return;
      e.preventDefault();
      void move(i, e.key === 'ArrowUp' ? i - 1 : i + 1);
    });
    return li;
  };

  /**
   * The picture of a step as a button: click or Enter opens it large.
   * @param {string} url
   * @param {string} instruction
   * @param {number} n
   * @returns {HTMLElement}
   */
  const shotButton = (url, instruction, n) => {
    const b = h(
      'button',
      { type: 'button', class: 'n-step-shot rv-shot', 'aria-label': `Enlarge the screenshot for step ${n}`, 'aria-haspopup': 'dialog' },
      h('img', { src: url, alt: '' }),
    );
    b.addEventListener('click', () => openLightbox({ url, title: `Step ${n}`, caption: instruction, returnFocus: b }));
    return b;
  };

  /** @param {HTMLElement} grip @param {number} index */
  const dragToReorder = (grip, index) => {
    grip.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault();
        void move(index, e.key === 'ArrowUp' ? index - 1 : index + 1);
      }
    });
    grip.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      grip.setPointerCapture(e.pointerId);
      const cards = /** @type {HTMLElement[]} */ ([...list.children]);
      const dragged = cards[index];
      if (!dragged) return;
      dragged.classList.add('rv-dragging');
      let target = index;
      /** @param {PointerEvent} ev */
      const moveFn = (ev) => {
        target = index;
        for (const [j, c] of cards.entries()) {
          const r = c.getBoundingClientRect();
          if (ev.clientY > r.top + r.height / 2) target = j >= index ? j : j + 1;
        }
        target = Math.min(Math.max(target, 0), cards.length - 1);
        for (const [j, c] of cards.entries()) {
          c.classList.toggle('rv-drop-before', j === target && target < index);
          c.classList.toggle('rv-drop-after', j === target && target > index);
        }
      };
      const up = () => {
        grip.removeEventListener('pointermove', moveFn);
        grip.removeEventListener('pointerup', up);
        for (const c of cards) c.classList.remove('rv-dragging', 'rv-drop-before', 'rv-drop-after');
        if (target !== index) void move(index, target, false);
      };
      grip.addEventListener('pointermove', moveFn);
      grip.addEventListener('pointerup', up);
    });
  };

  const hiddenBadge = () =>
    withTooltip(
      h('span', { class: 'n-badge', tabindex: '0' }, icon('eye-off'), 'Value hidden'),
      'Shuttle hid what was typed here because the field looks private.',
    );

  const render = async () => {
    // The count is the Pattern's: without steps in a trimmed or cut part and without the
    // navigations a step caused. The list below still shows every stored step.
    const total = steps.length;
    const n = aiStepCount(o.video(), steps);
    o.onCount(n);
    const hasWords = (o.transcript()?.cues.length ?? 0) > 0;
    const nothing = n === 0 && !hasWords;
    aiBtn.setAttribute('aria-disabled', String(nothing));
    aiBtn.dataset['tip'] = nothing ? 'Nothing to copy yet.' : 'Copy for AI';
    saveBtn.hidden = n === 0;
    const first = /** @type {any} */ (steps[0])?.page?.url ?? '';
    headerText.textContent = `Pattern: step-by-step guide · ${n} ${n === 1 ? 'step' : 'steps'}${first ? ` · starts at ${hostOf(first)}` : ''}`;
    headerText.hidden = total === 0;
    if (total === 0 && !lastDeleted) {
      o.onExpandedShot?.(null);
      body.replaceChildren(
        emptyState({
          icon: 'steps',
          title: 'No steps in this video.',
          body: 'Turn on Capture steps before you record to make a Pattern.',
        }),
      );
      return;
    }
    if (!steps.some((s) => s.id === expandedId)) {
      expandedId = o.onExpandedShot ? (steps[0]?.id ?? null) : expandedId;
    }
    const items = await Promise.all(steps.map((s, i) => card(s, i)));
    if (lastDeleted) {
      const undo = lastDeleted;
      const row = h(
        'li',
        { class: 'rv-step-undo' },
        h('span', {}, `Step ${undo.index + 1} deleted.`),
        button({ label: 'Undo', variant: 'quiet', size: 'sm', onClick: () => void undoDelete() }),
      );
      items.splice(Math.min(undo.index, items.length), 0, row);
    }
    list.replaceChildren(...items);
    body.replaceChildren(list);
  };

  list.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z' && lastDeleted) {
      if (e.target instanceof HTMLTextAreaElement) return;
      e.preventDefault();
      e.stopPropagation();
      void undoDelete();
    }
  });

  return {
    el,
    async load() {
      // Deleted when the page closed inside the undo time (or by another review tab longer ago).
      const now = Date.now();
      const gone = await db.takeDeletedSteps(videoId, (s) => typeof s.deletedAt === 'number' && now - s.deletedAt < UNDO_MS);
      for (const s of gone) if (s.shotFile) await opfs.deleteFile(videoId, `steps/${s.shotFile}`).catch(() => undefined);
      steps = await db.getSteps(videoId);
      await render();
    },
    /** Re-render (edits changed the step times). */
    refresh: () => void render(),
    /** @returns {number} The number of steps in the Pattern (what the Steps tab badge shows). */
    count: () => aiStepCount(o.video(), steps),
    steps: () => steps,
  };
}

/**
 * The one-line "Goal" at the top of the Steps tab: what the video shows how to do. It is the
 * Pattern's `goal` (pattern.json, pattern.md, Copy for AI); empty means the title. Saved on blur or
 * Enter like the title, then the Pattern is bumped and sent again (`onChanged`).
 * @param {Pick<StepsTabOptions, 'video'|'onChanged'>} o
 * @returns {HTMLElement}
 */
function goalField(o) {
  const videoId = o.video().id;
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
    await db.updateVideo(videoId, (rec) => ({ ...rec, goal: next }));
    await o.onChanged();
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
