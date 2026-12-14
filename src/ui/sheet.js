// @ts-check
/**
 * A side panel (400 px, on the right) in a wide window and a sheet that rises from the bottom in a
 * narrow one (native `<dialog>`; the CSS picks the shape). It has a visible title and a Close
 * button. Esc or a click outside closes it, and focus returns to `returnFocus`.
 */

import { h } from './dom.js';
import { icon } from './icon.js';

let counter = 0;

/**
 * @param {HTMLElement} content
 * @param {{ title: string, returnFocus: HTMLElement, onClose?: () => void }} o
 * @returns {{ close(): void }}
 */
export function openSheet(content, o) {
  const id = `n-sheet-${++counter}`;
  const close = h(
    'button',
    { type: 'button', class: 'n-iconbtn', 'aria-label': 'Close', onclick: () => sheet.close() },
    icon('close'),
  );
  const sheet = /** @type {HTMLDialogElement} */ (
    h(
      'dialog',
      { class: 'n-sheet', 'aria-labelledby': id },
      h('div', { class: 'n-sheet-grip', 'aria-hidden': 'true' }),
      h('div', { class: 'n-sheet-head' }, h('h2', { class: 'n-sheet-title', id }, o.title), close),
      h('div', { class: 'n-sheet-body' }, content),
    )
  );
  sheet.addEventListener('click', (event) => {
    if (event.target === sheet) sheet.close();
  });
  sheet.addEventListener('close', () => {
    sheet.remove();
    o.returnFocus.focus();
    o.onClose?.();
  });
  document.body.append(sheet);
  sheet.showModal();
  return { close: () => sheet.close() };
}
