// @ts-check
/**
 * A small menu under a button: arrow keys, Home and End, typeahead, Esc. Selecting an item or
 * pressing Esc closes it and puts focus back on the anchor.
 */

import { h } from './dom.js';
import { icon } from './icon.js';

/**
 * @param {HTMLElement} anchor
 * @param {{ label: string, icon?: string, onSelect: () => void, disabled?: boolean, danger?: boolean }[]} items
 */
export function openMenu(anchor, items) {
  const menu = h('div', { class: 'n-menu', role: 'menu' });
  /** @type {HTMLButtonElement[]} */
  const buttons = [];
  let typed = '';
  /** @type {ReturnType<typeof setTimeout>|null} */
  let typedTimer = null;

  const close = (/** @type {boolean} */ refocus) => {
    document.removeEventListener('pointerdown', outside, true);
    menu.remove();
    if (refocus) anchor.focus();
  };
  const outside = (/** @type {Event} */ event) => {
    if (!menu.contains(/** @type {Node} */ (event.target))) close(false);
  };
  const focusAt = (/** @type {number} */ index) => {
    const enabled = buttons.filter((b) => !b.disabled);
    enabled[(index + enabled.length) % enabled.length]?.focus();
  };

  for (const item of items) {
    const button = /** @type {HTMLButtonElement} */ (
      h(
        'button',
        {
          type: 'button',
          role: 'menuitem',
          class: `n-menu-item${item.danger ? ' n-menu-danger' : ''}`,
          disabled: item.disabled === true,
          tabindex: '-1',
          onclick: () => {
            close(true);
            item.onSelect();
          },
        },
        item.icon ? icon(item.icon) : null,
        h('span', {}, item.label),
      )
    );
    buttons.push(button);
    menu.append(button);
  }

  menu.addEventListener('keydown', (event) => {
    const enabled = buttons.filter((b) => !b.disabled);
    const at = enabled.indexOf(/** @type {HTMLButtonElement} */ (document.activeElement));
    if (event.key === 'ArrowDown') focusAt(at + 1);
    else if (event.key === 'ArrowUp') focusAt(at - 1);
    else if (event.key === 'Home') focusAt(0);
    else if (event.key === 'End') focusAt(enabled.length - 1);
    else if (event.key === 'Escape') close(true);
    else if (event.key === 'Tab') close(false);
    else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      typed += event.key.toLowerCase();
      if (typedTimer) clearTimeout(typedTimer);
      typedTimer = setTimeout(() => {
        typed = '';
      }, 600);
      enabled.find((b) => (b.textContent ?? '').toLowerCase().startsWith(typed))?.focus();
    } else return;
    event.preventDefault();
  });

  document.body.append(menu);
  // Under the button, in the window: pushed left when it would pass the right edge, and above the
  // button when there is no room below.
  const box = anchor.getBoundingClientRect();
  const size = menu.getBoundingClientRect();
  const below = box.bottom + 4;
  const top = below + size.height > window.innerHeight - 8 && box.top - 4 - size.height >= 8 ? box.top - 4 - size.height : below;
  menu.style.top = `${Math.round(top)}px`;
  menu.style.left = `${Math.max(8, Math.round(Math.min(box.left, window.innerWidth - size.width - 8)))}px`;
  document.addEventListener('pointerdown', outside, true);
  focusAt(0);
}
