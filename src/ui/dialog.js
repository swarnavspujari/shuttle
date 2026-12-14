// @ts-check
/**
 * A confirm dialog on a native `<dialog>`: the browser traps focus and Esc cancels. Focus goes to
 * the safe button first (Cancel for a danger action) and returns to where it was.
 */

import { h } from './dom.js';

let counter = 0;

/**
 * @param {{ title: string, body: string, confirmLabel: string, cancelLabel: string, danger?: boolean }} o
 * @returns {Promise<boolean>} True when confirmed.
 */
export function confirmDialog(o) {
  return new Promise((resolve) => {
    const id = `n-dialog-${++counter}`;
    const previous = /** @type {HTMLElement|null} */ (document.activeElement);
    let answer = false;
    const cancel = h('button', { type: 'button', class: 'n-btn', onclick: () => dialog.close() }, o.cancelLabel);
    const confirm = h(
      'button',
      {
        type: 'button',
        class: `n-btn ${o.danger ? 'n-btn-danger' : 'n-btn-primary'}`,
        onclick: () => {
          answer = true;
          dialog.close();
        },
      },
      o.confirmLabel,
    );
    const dialog = /** @type {HTMLDialogElement} */ (
      h(
        'dialog',
        { class: 'n-dialog', 'aria-labelledby': `${id}-t`, 'aria-describedby': `${id}-b` },
        h(
          'div',
          { class: 'n-dialog-body' },
          h('h2', { class: 'n-subtitle', id: `${id}-t` }, o.title),
          h('p', { id: `${id}-b` }, o.body),
        ),
        h('div', { class: 'n-dialog-actions' }, cancel, confirm),
      )
    );
    dialog.addEventListener('close', () => {
      dialog.remove();
      previous?.focus?.();
      resolve(answer);
    });
    document.body.append(dialog);
    dialog.showModal();
    (o.danger ? cancel : confirm).focus();
  });
}
