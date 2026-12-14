// @ts-check
/**
 * The trim timeline (screens.md 6.3): start and end handles, cut parts, the playhead, the cut
 * selection, undo and redo, the length readout and the save status line. Every handle is a
 * keyboard slider; nothing here needs a pointer.
 */

import { edits, time, ui, waveform } from './deps.js';
import { clamp, initialCut, msAtX, pct, rulerTicks, sliderKey, spokenDuration } from './pure.js';
import { button, iconButton } from './widgets.js';

/** @typedef {import('../shared/types.js').Edits} Edits */
/** @typedef {import('../shared/types.js').Range} Range */

const { h } = ui;
const MIN_KEPT_MS = 1000;

/**
 * @typedef {Object} TimelineOptions
 * @property {number} durationMs Original length.
 * @property {Edits} edits
 * @property {(e: Edits) => void} commit A finished change (one undo step).
 * @property {(e: Edits) => void} preview A change while dragging (no undo step yet).
 * @property {(originalMs: number) => void} seek
 * @property {() => number} playheadMs
 * @property {() => void} undo
 * @property {() => void} redo
 * @property {() => void} undoAll
 */

/**
 * @param {TimelineOptions} o
 */
export function createTimeline(o) {
  const d = o.durationMs;
  let current = o.edits;
  /** @type {Range|null} */
  let selection = null;
  let playhead = 0;

  // Ruler: labels at a round step, each tick at its true position.
  const ticks = rulerTicks(d);
  const ruler = h(
    'div',
    { class: 'n-ruler', 'aria-hidden': 'true' },
    ...ticks.map((t, i) => {
      const next = ticks[i + 1] ?? d;
      const span = h('span', {}, time.formatDuration(t));
      span.style.flex = `0 0 ${pct(next - t, d)}%`;
      return span;
    }),
  );

  const frames = h('div', { class: 'n-track-frames rv-frames' });
  const wave = /** @type {HTMLCanvasElement} */ (h('canvas', { class: 'rv-wave', 'aria-hidden': 'true', width: '1000', height: '56' }));
  const outStart = h('div', { class: 'n-trim-out n-trim-out-start' });
  const outEnd = h('div', { class: 'n-trim-out n-trim-out-end' });
  const cutsLayer = h('div', { class: 'rv-cuts' });

  const startHandle = slider('n-trim-handle n-trim-handle-start', 'Start of video');
  const endHandle = slider('n-trim-handle n-trim-handle-end', 'End of video');
  const trim = h('div', { class: 'n-trim' }, startHandle, endHandle);

  const selStart = slider('rv-sel-handle rv-sel-handle-start', 'Cut starts');
  const selEnd = slider('rv-sel-handle rv-sel-handle-end', 'Cut ends');
  const selBox = h('div', { class: 'rv-sel', hidden: true }, selStart, selEnd);

  const playheadEl = slider('n-playhead rv-playhead', 'Playhead');

  const track = h(
    'div',
    { class: 'n-track rv-track' },
    frames,
    wave,
    outStart,
    outEnd,
    cutsLayer,
    selBox,
    trim,
    playheadEl,
  );

  // Floating bar of the cut selection.
  const selLabel = h('span', { class: 'rv-cutbar-label' }, 'Cut 0:03');
  const cutBtn = button({ label: 'Cut', variant: 'danger', size: 'sm', onClick: () => applyCut() });
  const cancelBtn = iconButton({ icon: 'close', label: 'Cancel', size: 'sm', onClick: () => cancelCut() });
  const cutBar = h('div', { class: 'rv-cutbar', hidden: true }, selLabel, cutBtn, cancelBtn);

  const cutPartBtn = button({ label: 'Cut a part', icon: 'trim', onClick: () => startCut() });
  const undoBtn = button({ label: 'Undo', icon: 'undo', variant: 'quiet', onClick: () => undoIfEnabled() });
  const redoBtn = button({
    label: 'Redo',
    icon: 'undo',
    variant: 'quiet',
    className: 'rv-redo',
    onClick: () => redoIfEnabled(),
  });
  const readout = h('span', { class: 'rv-readout n-mono', role: 'text' }, '');
  const more = iconButton({
    icon: 'more',
    label: 'More trim options',
    onClick: () =>
      ui.openMenu(more, [{ label: 'Undo all changes', icon: 'undo', onSelect: () => o.undoAll() }]),
  });
  const status = h('p', { class: 'rv-save-status n-caption' }, '');
  const statusNotice = h('div', { class: 'rv-save-notice' });

  const el = h(
    'section',
    { class: 'n-timeline rv-timeline', 'aria-label': 'Trim' },
    ruler,
    track,
    cutBar,
    h(
      'div',
      { class: 'n-timeline-foot rv-timeline-foot' },
      cutPartBtn,
      undoBtn,
      redoBtn,
      h('span', { class: 'n-spacer' }),
      readout,
      more,
    ),
    statusNotice,
    status,
  );

  // Geometry -------------------------------------------------------------------------------------

  const trimEnd = () => current.trimEndMs ?? d;

  const render = () => {
    const s = current.trimStartMs;
    const e = trimEnd();
    outStart.style.width = `${pct(s, d)}%`;
    outEnd.style.width = `${100 - pct(e, d)}%`;
    trim.style.left = `${pct(s, d)}%`;
    trim.style.right = `${100 - pct(e, d)}%`;
    setSlider(startHandle, s, 0, e - MIN_KEPT_MS, time.formatDuration(s));
    setSlider(endHandle, e, s + MIN_KEPT_MS, d, time.formatDuration(e));

    cutsLayer.replaceChildren(
      ...current.cuts.map((cut, index) => {
        const gap = h(
          'div',
          { class: 'n-trim-out rv-cut' },
          iconButton({
            icon: 'undo',
            label: 'Bring back this part',
            size: 'sm',
            className: 'rv-bring-back',
            onClick: () => o.commit(edits.removeCut(current, index)),
          }),
        );
        gap.style.left = `${pct(cut.startMs, d)}%`;
        gap.style.width = `${pct(cut.endMs - cut.startMs, d)}%`;
        return gap;
      }),
    );

    selBox.hidden = !selection;
    cutBar.hidden = !selection;
    if (selection) {
      selBox.style.left = `${pct(selection.startMs, d)}%`;
      selBox.style.width = `${pct(selection.endMs - selection.startMs, d)}%`;
      setSlider(selStart, selection.startMs, s, selection.endMs - 100, time.formatDuration(selection.startMs));
      setSlider(selEnd, selection.endMs, selection.startMs + 100, e, time.formatDuration(selection.endMs));
      selLabel.textContent = `Cut ${cutLength(selection.endMs - selection.startMs)}`;
      cutBar.style.left = `${pct((selection.startMs + selection.endMs) / 2, d)}%`;
    }

    const original = d;
    const now = edits.editedDuration(current, d);
    const changed = edits.hasChanges(current);
    readout.textContent = changed
      ? `${time.formatDuration(original)} → ${time.formatDuration(now)}`
      : time.formatDuration(original);
    readout.setAttribute(
      'aria-label',
      changed
        ? `Length ${spokenDuration(original)}, now ${spokenDuration(now)}`
        : `Length ${spokenDuration(original)}`,
    );
    renderPlayhead();
  };

  const renderPlayhead = () => {
    playheadEl.style.left = `${pct(playhead, d)}%`;
    const editedMs = edits.toEdited(playhead, current, d);
    setSlider(playheadEl, playhead, 0, d, time.formatDuration(editedMs ?? 0));
  };

  // Changes --------------------------------------------------------------------------------------

  /** @param {number} ms @param {boolean} final */
  const moveStart = (ms, final) => {
    const next = edits.setTrimStart(current, clamp(ms, 0, trimEnd() - MIN_KEPT_MS), d);
    if (final) o.commit(next);
    else o.preview(next);
  };
  /** @param {number} ms @param {boolean} final */
  const moveEnd = (ms, final) => {
    const next = edits.setTrimEnd(current, clamp(ms, current.trimStartMs + MIN_KEPT_MS, d), d);
    if (final) o.commit(next);
    else o.preview(next);
  };

  const startCut = () => {
    selection = initialCut(o.playheadMs(), current.trimStartMs, trimEnd());
    render();
    selStart.focus();
  };
  const cancelCut = () => {
    selection = null;
    render();
    cutPartBtn.focus();
  };
  const applyCut = () => {
    if (!selection) return;
    const range = selection;
    selection = null;
    o.commit(edits.addCut(current, range, d));
    cutPartBtn.focus();
  };

  const undoIfEnabled = () => {
    if (undoBtn.getAttribute('aria-disabled') !== 'true') o.undo();
  };
  const redoIfEnabled = () => {
    if (redoBtn.getAttribute('aria-disabled') !== 'true') o.redo();
  };

  // Keyboard -------------------------------------------------------------------------------------

  startHandle.addEventListener('keydown', (e) => {
    const v = sliderKey(e, current.trimStartMs, 0, trimEnd() - MIN_KEPT_MS);
    if (v === null) return;
    e.preventDefault();
    moveStart(v, true);
    o.seek(v);
  });
  endHandle.addEventListener('keydown', (e) => {
    const v = sliderKey(e, trimEnd(), current.trimStartMs + MIN_KEPT_MS, d);
    if (v === null) return;
    e.preventDefault();
    moveEnd(v, true);
    o.seek(Math.max(v - 1, 0));
  });
  selStart.addEventListener('keydown', (e) => {
    if (!selection) return;
    const v = sliderKey(e, selection.startMs, current.trimStartMs, selection.endMs - 100);
    if (v === null) return;
    e.preventDefault();
    selection = { startMs: v, endMs: selection.endMs };
    render();
    o.seek(v);
  });
  selEnd.addEventListener('keydown', (e) => {
    if (!selection) return;
    const v = sliderKey(e, selection.endMs, selection.startMs + 100, trimEnd());
    if (v === null) return;
    e.preventDefault();
    selection = { startMs: selection.startMs, endMs: v };
    render();
    o.seek(v);
  });
  playheadEl.addEventListener('keydown', (e) => {
    const v = sliderKey(e, playhead, 0, d);
    if (v === null) return;
    e.preventDefault();
    o.seek(v);
  });

  // Pointer --------------------------------------------------------------------------------------

  /**
   * @param {HTMLElement} handle
   * @param {(ms: number, final: boolean) => void} onMove
   */
  const draggable = (handle, onMove) => {
    handle.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      handle.focus();
      handle.setPointerCapture(e.pointerId);
      const rect = track.getBoundingClientRect();
      /** @param {PointerEvent} ev */
      const move = (ev) => onMove(msAtX(ev.clientX, rect, d), false);
      /** @param {PointerEvent} ev */
      const up = (ev) => {
        handle.removeEventListener('pointermove', move);
        handle.removeEventListener('pointerup', up);
        handle.removeEventListener('pointercancel', up);
        onMove(msAtX(ev.clientX, rect, d), true);
      };
      handle.addEventListener('pointermove', move);
      handle.addEventListener('pointerup', up);
      handle.addEventListener('pointercancel', up);
    });
  };
  draggable(startHandle, (ms, final) => {
    moveStart(ms, final);
    o.seek(clamp(ms, 0, trimEnd() - MIN_KEPT_MS));
  });
  draggable(endHandle, (ms, final) => {
    moveEnd(ms, final);
    o.seek(Math.max(clamp(ms, current.trimStartMs + MIN_KEPT_MS, d) - 1, 0));
  });
  draggable(selStart, (ms) => {
    if (!selection) return;
    selection = { startMs: clamp(ms, current.trimStartMs, selection.endMs - 100), endMs: selection.endMs };
    render();
    o.seek(selection.startMs);
  });
  draggable(selEnd, (ms) => {
    if (!selection) return;
    selection = { startMs: selection.startMs, endMs: clamp(ms, selection.startMs + 100, trimEnd()) };
    render();
    o.seek(selection.endMs);
  });

  // Click or drag on the strip seeks.
  track.addEventListener('pointerdown', (e) => {
    if (e.target instanceof Element && e.target.closest('button, [role="slider"]:not(.rv-playhead)')) {
      return;
    }
    const rect = track.getBoundingClientRect();
    o.seek(msAtX(e.clientX, rect, d));
    track.setPointerCapture(e.pointerId);
    /** @param {PointerEvent} ev */
    const move = (ev) => o.seek(msAtX(ev.clientX, rect, d));
    const up = () => {
      track.removeEventListener('pointermove', move);
      track.removeEventListener('pointerup', up);
    };
    track.addEventListener('pointermove', move);
    track.addEventListener('pointerup', up);
  });

  render();

  return {
    el,
    /** @param {Edits} e */
    setEdits(e) {
      current = e;
      if (selection) {
        const s = Math.max(selection.startMs, current.trimStartMs);
        const t = Math.min(selection.endMs, trimEnd());
        selection = t - s >= 100 ? { startMs: s, endMs: t } : null;
      }
      render();
    },
    /** @param {number} ms */
    setPlayhead(ms) {
      playhead = ms;
      renderPlayhead();
    },
    /** @param {{ canUndo: boolean, canRedo: boolean }} s */
    setHistory(s) {
      undoBtn.setAttribute('aria-disabled', String(!s.canUndo));
      redoBtn.setAttribute('aria-disabled', String(!s.canRedo));
    },
    /** @param {string} text */
    setStatus(text) {
      status.textContent = text;
    },
    /** @param {HTMLElement|null} n A notice (save failure) or null. */
    setNotice(n) {
      statusNotice.replaceChildren(...(n ? [n] : []));
    },
    /** @param {HTMLCanvasElement[]|ImageBitmap[]|HTMLElement[]} list */
    setFrames(list) {
      frames.replaceChildren(
        .../** @type {HTMLElement[]} */ (list).map((node) => {
          node.classList.add('rv-frame');
          return node;
        }),
      );
      track.classList.add('rv-has-frames');
    },
    /** @param {Float32Array} peaks */
    setWaveform(peaks) {
      // The waveform path (src/lib/waveform.js) drawn on a canvas stretched over the strip.
      const ctx = wave.getContext('2d');
      if (!ctx) return;
      ctx.clearRect(0, 0, wave.width, wave.height);
      ctx.strokeStyle = getComputedStyle(wave).color;
      ctx.lineWidth = 2;
      ctx.stroke(new Path2D(waveform.peaksToPath(peaks, wave.width, wave.height)));
      track.classList.add('rv-has-wave');
    },
    startCut,
    /** I, O, X and Delete (screens.md 6.3). @param {string} key @returns {boolean} */
    cutKey(key) {
      const k = key.toLowerCase();
      const ph = clamp(o.playheadMs(), current.trimStartMs, trimEnd());
      if (k === 'i') {
        const end = selection ? Math.max(selection.endMs, ph + 100) : Math.min(ph + 3000, trimEnd());
        selection = { startMs: Math.min(ph, end - 100), endMs: end };
      } else if (k === 'o') {
        const start = selection ? Math.min(selection.startMs, ph - 100) : Math.max(ph - 3000, current.trimStartMs);
        selection = { startMs: start, endMs: Math.max(ph, start + 100) };
      } else if (k === 'x' || k === 'delete') {
        if (!selection) return false;
        applyCut();
        return true;
      } else {
        return false;
      }
      render();
      return true;
    },
    undoButton: undoBtn,
    redoButton: redoBtn,
  };

  /**
   * @param {string} className
   * @param {string} label
   * @returns {HTMLElement}
   */
  function slider(className, label) {
    const node = h('div', {
      class: className,
      role: 'slider',
      tabindex: '0',
      'aria-label': label,
      'aria-valuemin': '0',
      'aria-valuemax': '0',
      'aria-valuenow': '0',
      'aria-orientation': 'horizontal',
    });
    return node;
  }
}

/**
 * "0:03", or "0:01.4" when the length is not whole seconds (a short cut would read "0:00").
 * @param {number} ms
 * @returns {string}
 */
function cutLength(ms) {
  const tenths = Math.round(ms / 100) % 10;
  return tenths === 0 ? time.formatDuration(Math.round(ms / 1000) * 1000) : `${time.formatDuration(ms)}.${tenths}`;
}

/**
 * @param {HTMLElement} node
 * @param {number} value ms
 * @param {number} min ms
 * @param {number} max ms
 * @param {string} text
 */
function setSlider(node, value, min, max, text) {
  node.setAttribute('aria-valuemin', String(Math.round(min / 100) / 10));
  node.setAttribute('aria-valuemax', String(Math.round(max / 100) / 10));
  node.setAttribute('aria-valuenow', String(Math.round(value / 100) / 10));
  node.setAttribute('aria-valuetext', text);
}

