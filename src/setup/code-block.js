// @ts-check
/**
 * A block of commands with a Copy button. Used on the setup page and in the popup's server note,
 * so both show the same thing. Styles: `code-block.css`.
 */

import { copyText } from '../ui/clipboard.js';
import { h } from '../ui/dom.js';
import { icon } from '../ui/icon.js';
import { announce } from '../ui/live.js';
import { showToast } from '../ui/toast.js';

/**
 * @param {readonly string[]} lines One command per line; Copy puts them on the clipboard one per line.
 * @param {string} label Accessible name of the block.
 * @returns {HTMLElement}
 */
export function codeBlock(lines, label) {
  const text = h('span', {}, 'Copy');
  const button = /** @type {HTMLButtonElement} */ (
    h(
      'button',
      {
        type: 'button',
        class: 'n-btn n-btn-sm setup-copy',
        onclick: async () => {
          const ok = await copyText(lines.join('\n'));
          if (!ok) {
            showToast("Couldn't copy. Select the text and copy it.", { tone: 'danger' });
            return;
          }
          button.setAttribute('data-done', '');
          text.textContent = 'Copied';
          announce('Copied');
          setTimeout(() => {
            button.removeAttribute('data-done');
            text.textContent = 'Copy';
          }, 1500);
        },
      },
      icon('copy'),
      text,
    )
  );
  return h(
    'div',
    { class: 'setup-code' },
    h('pre', { class: 'setup-pre', 'aria-label': label }, ...lines.map((line, i) => h('code', { class: 'n-mono' }, line, i < lines.length - 1 ? '\n' : ''))),
    button,
  );
}
