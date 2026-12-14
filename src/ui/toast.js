// @ts-check
/**
 * One toast at a time, bottom centre (screens.md 8.1). 4 s, or 8 s when it has an action. It
 * waits while the pointer or the focus is on it. The region exists from the first call and is a
 * polite live region, so the text is read once.
 */

import { h } from './dom.js';
import { icon } from './icon.js';

const SHORT_MS = 4000;
const LONG_MS = 8000;

/** @type {HTMLElement|null} */
let region = null;
/** @type {ReturnType<typeof setTimeout>|null} */
let timer = null;

/** @returns {HTMLElement} */
function getRegion() {
  if (region && region.isConnected) return region;
  region = h('div', { class: 'n-toast-region', 'aria-live': 'polite', role: 'status' });
  document.body.append(region);
  return region;
}

/**
 * @param {string} text
 * @param {{ action?: { label: string, onClick: () => void }, timeoutMs?: number, tone?: 'info'|'danger' }} [opts]
 */
export function showToast(text, opts = {}) {
  const host = getRegion();
  if (timer) clearTimeout(timer);
  const total = opts.timeoutMs ?? (opts.action ? LONG_MS : SHORT_MS);
  let hovering = false;
  let expired = false;

  const dismiss = () => {
    if (toast.isConnected) toast.remove();
  };
  const arm = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      expired = true;
      if (!hovering) dismiss();
    }, total);
  };

  const toast = h(
    'div',
    {
      class: `n-toast${opts.tone === 'danger' ? ' n-toast-danger' : ''}`,
      onmouseenter: () => {
        hovering = true;
      },
      onmouseleave: () => {
        hovering = false;
        if (expired) dismiss();
      },
      onfocusin: () => {
        hovering = true;
      },
      onfocusout: () => {
        hovering = false;
        if (expired) dismiss();
      },
    },
    icon(opts.tone === 'danger' ? 'warning' : 'check'),
    h('span', {}, text),
    opts.action
      ? h(
          'button',
          {
            type: 'button',
            class: 'n-btn n-btn-link',
            onclick: () => {
              dismiss();
              opts.action?.onClick();
            },
          },
          opts.action.label,
        )
      : null,
  );
  host.replaceChildren(toast);
  arm();
}
