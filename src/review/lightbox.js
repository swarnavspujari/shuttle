// @ts-check
/**
 * "Enlarge a screenshot": the picture of a step at the largest size the window allows, in a native
 * `<dialog>` (the browser traps focus and Esc closes it). A click anywhere closes it too, and
 * focus returns to the picture that was clicked.
 */

import { ui } from './deps.js';

const { h, icon } = ui;

let counter = 0;

/**
 * @param {{ url: string, title: string, caption: string, returnFocus: HTMLElement }} o
 *   `title` is the heading ("Step 3"), `caption` the instruction under the picture.
 * @returns {{ close(): void }}
 */
export function openLightbox(o) {
  const id = `rv-lightbox-${++counter}`;
  // No tooltip here: a tooltip sits on the page, under the dialog.
  const close = h('button', { type: 'button', class: 'n-iconbtn', 'aria-label': 'Close', onclick: () => dialog.close() }, icon('close'));
  const dialog = /** @type {HTMLDialogElement} */ (
    h(
      'dialog',
      { class: 'rv-lightbox', 'aria-labelledby': id },
      h('div', { class: 'rv-lightbox-head' }, h('h2', { class: 'rv-lightbox-title', id }, o.title), close),
      h('img', { class: 'rv-lightbox-img', src: o.url, alt: o.caption }),
      h('p', { class: 'rv-lightbox-caption' }, o.caption),
    )
  );
  dialog.addEventListener('click', (e) => {
    // The picture, the backdrop and the caption close it; the Close button has its own handler.
    if (!(e.target instanceof Element) || !e.target.closest('.rv-lightbox-head')) dialog.close();
  });
  dialog.addEventListener('close', () => {
    dialog.remove();
    if (o.returnFocus.isConnected) o.returnFocus.focus();
  });
  document.body.append(dialog);
  dialog.showModal();
  close.focus();
  return { close: () => dialog.close() };
}
