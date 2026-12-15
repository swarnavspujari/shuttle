// @ts-check
/**
 * The Transcript tab (screens.md 6.4): every state, click a line to seek, search with <mark>,
 * copy. Lines inside cut parts are gone and times are edited time (the caller passes the
 * transcript already mapped through the edits).
 */

import { time, transcripts, ui } from './deps.js';
import { splitMatches } from './pure.js';
import { button, emptyState, iconButton, notice } from './widgets.js';

/** @typedef {import('../shared/types.js').Transcript} Transcript */

const { h, icon } = ui;
const USER_SCROLL_HOLD_MS = 5000;

/**
 * @typedef {Object} TranscriptView
 * @property {'no-server'|'not-sent'|'no-sound'|'writing'|'limit'|'failed'|'no-speech'|'done'} state
 * @property {Transcript|null} transcript In edited time.
 * @property {number} done
 * @property {number} total
 * @property {number|null} retryAt Epoch ms (daily limit).
 */

/**
 * @param {{ seekEdited: ((ms: number) => void)|null, onSetup: () => void, onRetry: () => void }} o
 *   `seekEdited` is null when there is no video to seek (a steps capture with narration): the lines
 *   then show their time as plain text.
 */
export function createTranscriptTab(o) {
  const panel = h('div', { class: 'rv-transcript' });
  /** @type {TranscriptView|null} */
  let view = null;
  let query = '';
  let matchIndex = 0;
  /** @type {{ cueIndex: number, start: number, end: number }[]} */
  let matches = [];
  /** @type {HTMLElement[]} */
  let lineEls = [];
  let activeIndex = -1;
  let userScrollAt = 0;

  const input = /** @type {HTMLInputElement} */ (
    h('input', {
      class: 'n-input',
      type: 'search',
      placeholder: 'Search transcript',
      'aria-label': 'Search transcript',
      'aria-keyshortcuts': '/',
    })
  );
  const counter = h('span', { class: 'rv-search-count n-caption n-muted' }, '');
  const prevBtn = iconButton({ icon: 'chevron-down', label: 'Previous match', size: 'sm', className: 'rv-up', onClick: () => step(-1) });
  const nextBtn = iconButton({ icon: 'chevron-down', label: 'Next match', size: 'sm', onClick: () => step(1) });
  const searchRow = h(
    'div',
    { class: 'rv-search' },
    h('div', { class: 'n-input-wrap rv-search-field' }, icon('search'), input),
    counter,
    prevBtn,
    nextBtn,
  );
  const list = h('div', { class: 'n-transcript rv-lines', role: 'group', 'aria-label': 'Transcript lines' });
  const empty = h('p', { class: 'rv-no-match n-muted', hidden: true }, '');
  const copyBtn = button({ label: 'Copy', icon: 'copy', onClick: () => void copy() });

  list.addEventListener('wheel', () => (userScrollAt = Date.now()), { passive: true });
  list.addEventListener('touchmove', () => (userScrollAt = Date.now()), { passive: true });

  input.addEventListener('input', () => {
    query = input.value;
    matchIndex = 0;
    renderLines();
    revealMatch();
    if (query.trim()) {
      ui.announce(matches.length > 0 ? `${matchIndex + 1} of ${matches.length}` : `No matches for "${query.trim()}".`);
    }
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      step(e.shiftKey ? -1 : 1);
    } else if (e.key === 'Escape' && input.value) {
      e.preventDefault();
      input.value = '';
      query = '';
      renderLines();
    }
  });

  /** @param {1|-1} dir */
  const step = (dir) => {
    if (matches.length === 0) return;
    matchIndex = (matchIndex + dir + matches.length) % matches.length;
    renderLines();
    revealMatch();
  };

  const revealMatch = () => {
    const m = matches[matchIndex];
    if (m) lineEls[m.cueIndex]?.scrollIntoView({ block: 'nearest' });
  };

  const copy = async () => {
    if (!view?.transcript) return;
    const ok = await ui.copyText(transcripts.toPlainText(view.transcript));
    if (ok) ui.showToast('Transcript copied');
    else ui.showToast("Couldn't copy. Click the page, then try again.");
  };

  const renderLines = () => {
    const t = view?.transcript;
    if (!t) {
      list.replaceChildren();
      lineEls = [];
      return;
    }
    matches = query.trim() ? transcripts.searchTranscript(t, query) : [];
    if (matchIndex >= matches.length) matchIndex = 0;
    const current = matches[matchIndex];
    lineEls = t.cues.map((cue, i) => {
      const text = h('span', { class: 'n-tline-text' });
      let occurrence = 0;
      for (const piece of splitMatches(cue.text, query)) {
        if (piece.match) {
          const isCurrent =
            current !== undefined &&
            current.cueIndex === i &&
            matches.filter((m) => m.cueIndex === i).indexOf(current) === occurrence;
          text.append(h('mark', { class: isCurrent ? 'rv-mark-current' : null }, piece.text));
          occurrence += 1;
        } else {
          text.append(piece.text);
        }
      }
      const seek = o.seekEdited;
      const timeEl = h('span', { class: 'n-tline-time' }, time.formatDuration(cue.startMs));
      if (!seek) return h('div', { class: 'n-tline rv-tline rv-tline-static' }, timeEl, text);
      const line = h(
        'button',
        {
          type: 'button',
          class: 'n-tline rv-tline',
          'aria-current': i === activeIndex ? 'true' : null,
        },
        timeEl,
        text,
      );
      line.addEventListener('click', () => {
        seek(cue.startMs);
        setActive(i, false);
      });
      return line;
    });
    list.replaceChildren(...lineEls);
    const searching = query.trim().length > 0;
    counter.textContent = searching && matches.length > 0 ? `${matchIndex + 1} of ${matches.length}` : '';
    prevBtn.hidden = !searching || matches.length === 0;
    nextBtn.hidden = !searching || matches.length === 0;
    empty.hidden = !searching || matches.length > 0;
    empty.textContent = `No matches for "${query.trim()}".`;
  };

  /** @param {number} index @param {boolean} scroll */
  const setActive = (index, scroll) => {
    if (index === activeIndex) return;
    lineEls[activeIndex]?.removeAttribute('aria-current');
    activeIndex = index;
    const line = lineEls[index];
    if (!line) return;
    line.setAttribute('aria-current', 'true');
    if (scroll && Date.now() - userScrollAt > USER_SCROLL_HOLD_MS && panel.isConnected) {
      line.scrollIntoView({ block: 'nearest' });
    }
  };

  const render = () => {
    if (!view) return;
    /** @type {(Node)[]} */
    const parts = [];
    switch (view.state) {
      case 'no-server':
        parts.push(
          emptyState({
            icon: 'captions',
            title: 'Transcripts need your server.',
            action: button({ label: 'Set up your server', onClick: () => o.onSetup() }),
          }),
        );
        break;
      case 'not-sent':
        parts.push(emptyState({ icon: 'captions', title: 'Send the link to get a transcript.' }));
        break;
      case 'no-sound':
        parts.push(emptyState({ icon: 'captions', title: "This video has no sound, so there's no transcript." }));
        break;
      case 'no-speech':
        parts.push(emptyState({ icon: 'captions', title: 'No speech found in this video.' }));
        break;
      case 'limit': {
        const after = view.retryAt
          ? new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(view.retryAt)
          : '';
        parts.push(
          notice({
            tone: 'warn',
            text: `Your server reached today's free transcript limit. The rest will be done after ${after}.`,
          }),
        );
        if (view.transcript?.cues.length) parts.push(list);
        break;
      }
      case 'failed':
        parts.push(
          notice({
            tone: 'error',
            text: "Part of the transcript couldn't be written.",
            action: { label: 'Try again', onClick: () => o.onRetry() },
          }),
        );
        if (view.transcript?.cues.length) parts.push(list);
        break;
      case 'writing': {
        const label = `Writing the transcript… ${view.done} of ${view.total} parts`;
        const bar = /** @type {HTMLProgressElement} */ (
          h('progress', { class: 'n-progress', max: String(Math.max(view.total, 1)), 'aria-label': label })
        );
        bar.value = view.done;
        parts.push(h('div', { class: 'rv-writing' }, h('div', { class: 'n-progress-label' }, h('span', {}, label)), bar));
        if (view.transcript?.cues.length) parts.push(list);
        break;
      }
      case 'done':
        parts.push(searchRow, empty, list, h('div', { class: 'rv-tab-foot' }, copyBtn));
        break;
    }
    renderLines();
    panel.replaceChildren(...parts);
  };

  return {
    el: panel,
    searchInput: input,
    /** @param {TranscriptView} next */
    update(next) {
      const same =
        view !== null &&
        view.state === next.state &&
        view.done === next.done &&
        JSON.stringify(view.transcript) === JSON.stringify(next.transcript);
      view = next;
      if (!same) render();
    },
    /** @param {number} editedMs */
    setTime(editedMs) {
      if (!view?.transcript) return;
      setActive(transcripts.activeCueIndex(view.transcript, editedMs), true);
    },
    /** @param {boolean} playing */
    setPlaying(playing) {
      list.toggleAttribute('data-playing', playing);
    },
  };
}
