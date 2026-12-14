// @ts-check
/**
 * The 3-2-1 countdown (docs/product/screens.md 2). Used full-viewport by the countdown frame in
 * tab mode and over the preview in the control window. It adds seconds between the click and the
 * recording, so Enter, "Start now" or a click on the number starts the recording at once, and
 * "Skip the countdown next time" turns it off for the next recordings.
 */

import { createLive, h, reducedMotion } from './ui.js';

/**
 * @typedef {Object} CountdownOptions
 * @property {number} seconds
 * @property {() => void} onDone Called after the overlay left the DOM and two frames were drawn.
 * @property {() => void} onCancel Esc or Cancel.
 * @property {(skip: boolean) => void} [onRememberSkip] Shows "Skip the countdown next time" and
 *   calls this when it is switched on or off. It does not start the recording.
 * @property {'page'|'window'} [variant] `window`: 64 px numeral, no full-page scrim.
 * @property {import('./ui.js').Live} [live] Live regions to use (default: new ones in `root`).
 */

/**
 * @returns {Promise<void>}
 */
const nextFrame = () => new Promise((resolve) => requestAnimationFrame(() => resolve()));

/**
 * @param {HTMLElement} root
 * @param {CountdownOptions} o
 * @returns {{ cancel(): void, element: HTMLElement }}
 */
export function runCountdown(root, o) {
  const variant = o.variant ?? 'page';
  const live = o.live ?? createLive(root);
  let left = Math.max(1, Math.round(o.seconds));
  let finished = false;

  const numeral = h('div', { class: 'n-countdown b3-count-num', 'aria-hidden': 'true' }, String(left));
  const caption = h('p', { class: 'b3-count-text', 'aria-hidden': 'true' }, `Recording starts in ${left}`);
  const startButton = h(
    'button',
    { type: 'button', class: 'n-btn n-btn-primary b3-count-start' },
    'Start now',
    h('span', { class: 'n-kbd', 'aria-hidden': 'true' }, 'Enter'),
  );
  startButton.setAttribute('aria-keyshortcuts', 'Enter');
  const cancelButton = h(
    'button',
    { type: 'button', class: 'n-btn b3-count-cancel' },
    'Cancel',
    h('span', { class: 'n-kbd', 'aria-hidden': 'true' }, 'Esc'),
  );
  cancelButton.setAttribute('aria-keyshortcuts', 'Escape');
  /** @type {HTMLElement|null} */
  let skipRow = null;
  if (o.onRememberSkip) {
    const remember = o.onRememberSkip;
    const box = /** @type {HTMLInputElement} */ (h('input', { type: 'checkbox', class: 'n-check', id: 'b3-count-skip' }));
    box.addEventListener('change', () => {
      remember(box.checked);
      live.polite(box.checked ? 'No countdown next time' : 'Countdown next time');
    });
    skipRow = h('label', { class: 'b3-count-skip', for: 'b3-count-skip' }, box, 'Skip the countdown next time');
  }
  const overlay = h(
    'div',
    { class: `b3-count b3-count-${variant}`, role: 'dialog', 'aria-label': 'Countdown' },
    numeral,
    h(
      'div',
      { class: 'b3-count-body' },
      caption,
      h('div', { class: 'b3-count-actions' }, startButton, cancelButton),
      skipRow,
    ),
  );
  root.append(overlay);
  startButton.focus();
  live.assertive(`Recording starts in ${left}`);

  /** @type {ReturnType<typeof setInterval>} */
  let timer;

  function cleanup() {
    finished = true;
    clearInterval(timer);
    document.removeEventListener('keydown', onKey, true);
    overlay.remove();
  }

  function cancel() {
    if (finished) return;
    cleanup();
    o.onCancel();
  }

  /** Ends the countdown: the recording starts now. */
  function startNow() {
    if (finished) return;
    cleanup();
    // The overlay is out of the DOM; two drawn frames later it is out of the picture too.
    void nextFrame()
      .then(nextFrame)
      .then(() => o.onDone());
  }

  /** @param {KeyboardEvent} e */
  function onKey(e) {
    if (e.key === 'Escape') {
      e.preventDefault();
      cancel();
    } else if (e.key === 'Enter' && e.target !== cancelButton) {
      // Enter starts, except on Cancel, where it cancels like a click.
      e.preventDefault();
      startNow();
    }
  }

  startButton.addEventListener('click', startNow);
  cancelButton.addEventListener('click', cancel);
  // A click on the number, the words or the empty part starts it too.
  overlay.addEventListener('click', (e) => {
    if (!(e.target instanceof Element) || !e.target.closest('button, label, input')) startNow();
  });
  document.addEventListener('keydown', onKey, true);

  timer = setInterval(() => {
    if (finished) return;
    left -= 1;
    if (left <= 0) {
      startNow();
      return;
    }
    numeral.textContent = String(left);
    caption.textContent = `Recording starts in ${left}`;
    if (!reducedMotion()) {
      numeral.classList.remove('b3-pop');
      void numeral.offsetWidth;
      numeral.classList.add('b3-pop');
    }
    live.assertive(String(left));
  }, 1000);

  return { cancel, element: overlay };
}
