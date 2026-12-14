// @ts-check
/**
 * The microphone level bar: `role="meter"`, 20 small bars. It rises at once and falls a little
 * slower so a voice reads as a voice (no easing when the person asks for reduced motion).
 */

import { h } from './dom.js';
import { levelWord } from './level.js';

/**
 * @param {{ label: string, bars?: number }} o
 * @returns {{ el: HTMLElement, set(fraction: number): void, reset(): void }}
 */
export function createMeter({ label, bars = 20 }) {
  const cells = Array.from({ length: bars }, () => h('span', { class: 'n-meter-bar' }));
  const el = h(
    'div',
    {
      class: 'n-meter',
      role: 'meter',
      'aria-label': label,
      'aria-valuemin': '0',
      'aria-valuemax': '100',
      'aria-valuenow': '0',
      'aria-valuetext': 'No sound',
    },
    ...cells,
  );
  const reduced = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)');
  let shown = 0;
  let lastAria = 0;
  let lastLit = -1;

  /** @param {number} fraction */
  function set(fraction) {
    const target = Math.min(1, Math.max(0, fraction));
    shown = reduced?.matches || target >= shown ? target : Math.max(target, shown - 0.06);
    const lit = Math.round(shown * bars);
    if (lit !== lastLit) {
      lastLit = lit;
      cells.forEach((cell, index) => {
        if (index < lit) cell.setAttribute('data-on', index >= bars - 2 ? 'hot' : '');
        else cell.removeAttribute('data-on');
      });
    }
    const now = Date.now();
    if (now - lastAria >= 250) {
      lastAria = now;
      el.setAttribute('aria-valuenow', String(Math.round(shown * 100)));
      el.setAttribute('aria-valuetext', levelWord(shown));
    }
  }

  function reset() {
    shown = 0;
    lastLit = -1;
    lastAria = 0;
    set(0);
  }

  return { el, set, reset };
}
