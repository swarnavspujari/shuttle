// @ts-check
/**
 * Small building blocks for the review and library pages, made from the Notions classes
 * (src/ui/base.css, shuttle.css). Text is always set as text nodes.
 */

import { ui } from './deps.js';

const { h, icon } = ui;

/** @type {HTMLElement|null} */
let tooltipEl = null;
/** @type {HTMLElement|null} */
let tooltipFor = null;

/** Hides the tooltip (Esc, scroll, pointer away). */
export function hideTooltip() {
  tooltipEl?.remove();
  tooltipEl = null;
  tooltipFor = null;
}

/**
 * Shows a Notions tooltip above `target` with its `data-tip` text (on hover and on focus).
 * It stays while the pointer is over it, and Esc hides it (WCAG 1.4.13).
 * @param {HTMLElement} target
 */
function showTooltip(target) {
  const text = target.dataset['tip'];
  if (!text) return;
  hideTooltip();
  const el = h('span', { class: 'n-tooltip rv-tooltip', role: 'tooltip' }, text);
  document.body.append(el);
  const r = target.getBoundingClientRect();
  const w = el.offsetWidth;
  const left = Math.min(Math.max(8, r.left + r.width / 2 - w / 2), window.innerWidth - w - 8);
  const top = r.top - el.offsetHeight - 8;
  el.style.left = `${left}px`;
  el.style.top = `${top < 4 ? r.bottom + 8 : top}px`;
  if (top < 4) el.classList.add('rv-tooltip-below');
  tooltipEl = el;
  tooltipFor = target;
}

/**
 * Gives `el` a tooltip. Icon-only controls also get the same text as their accessible name.
 * @param {HTMLElement} el
 * @param {string} text
 * @returns {HTMLElement}
 */
export function withTooltip(el, text) {
  el.dataset['tip'] = text;
  el.addEventListener('pointerenter', () => showTooltip(el));
  el.addEventListener('pointerleave', (e) => {
    const to = /** @type {Node|null} */ (e.relatedTarget);
    if (!tooltipEl || !to || !tooltipEl.contains(to)) hideTooltip();
  });
  el.addEventListener('focus', () => {
    if (el.matches(':focus-visible')) showTooltip(el);
  });
  el.addEventListener('blur', hideTooltip);
  return el;
}

/**
 * Changes the tooltip text (and shows the new text if it is open on this element).
 * @param {HTMLElement} el
 * @param {string} text
 */
export function setTooltip(el, text) {
  el.dataset['tip'] = text;
  if (tooltipFor === el && tooltipEl) tooltipEl.textContent = text;
}

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && tooltipEl) hideTooltip();
});
document.addEventListener('scroll', hideTooltip, true);

/**
 * @param {{ icon: string, label: string, onClick?: (e: MouseEvent) => void, size?: 'sm'|'md'|'lg',
 *   pressed?: boolean, className?: string }} o
 * @returns {HTMLButtonElement}
 */
export function iconButton(o) {
  const size = o.size && o.size !== 'md' ? ` n-iconbtn-${o.size}` : '';
  const b = /** @type {HTMLButtonElement} */ (
    h(
      'button',
      {
        type: 'button',
        class: `n-iconbtn${size}${o.className ? ` ${o.className}` : ''}`,
        'aria-label': o.label,
        'aria-pressed': o.pressed === undefined ? null : String(o.pressed),
      },
      icon(o.icon),
    )
  );
  if (o.onClick) b.addEventListener('click', o.onClick);
  withTooltip(b, o.label);
  return b;
}

/**
 * @param {{ label: string, icon?: string, variant?: 'primary'|'secondary'|'quiet'|'danger'|'link',
 *   size?: 'sm'|'md'|'lg', onClick?: (e: MouseEvent) => void, className?: string,
 *   iconAfter?: string }} o
 * @returns {HTMLButtonElement}
 */
export function button(o) {
  const variant = o.variant && o.variant !== 'secondary' ? ` n-btn-${o.variant}` : '';
  const size = o.size && o.size !== 'md' ? ` n-btn-${o.size}` : '';
  const b = /** @type {HTMLButtonElement} */ (
    h(
      'button',
      { type: 'button', class: `n-btn${variant}${size}${o.className ? ` ${o.className}` : ''}` },
      o.icon ? icon(o.icon) : null,
      h('span', { class: 'rv-btn-label' }, o.label),
      o.iconAfter ? icon(o.iconAfter) : null,
    )
  );
  if (o.onClick) b.addEventListener('click', o.onClick);
  return b;
}

/**
 * Sets the visible label of a button made by `button()`.
 * @param {HTMLElement} b
 * @param {string} label
 * @param {string} [iconName] Replaces the leading icon.
 */
export function setButtonLabel(b, label, iconName) {
  const span = b.querySelector('.rv-btn-label');
  if (span) span.textContent = label;
  if (iconName) {
    const old = b.querySelector('.n-icon');
    const next = icon(iconName);
    if (old && old !== b.lastElementChild) old.replaceWith(next);
    else b.prepend(next);
  }
}

/**
 * @param {{ tone: 'info'|'warn'|'error'|'success', text: string, action?: { label: string, onClick: () => void } }} o
 * @returns {HTMLElement}
 */
export function notice(o) {
  const tone = o.tone === 'error' ? 'danger' : o.tone;
  const iconName = o.tone === 'info' ? 'info' : o.tone === 'success' ? 'check' : o.tone === 'error' ? 'error' : 'warning';
  /** @type {HTMLElement|null} */
  let action = null;
  if (o.action) {
    const a = o.action;
    action = button({ label: a.label, variant: 'secondary', size: 'sm', onClick: () => a.onClick() });
  }
  return h(
    'div',
    { class: `n-notice n-notice-${tone} rv-notice`, role: o.tone === 'error' ? 'alert' : 'status' },
    icon(iconName),
    h('p', { class: 'rv-notice-text' }, o.text),
    action,
  );
}

/**
 * @param {{ icon: string, title: string, body?: string, action?: HTMLElement }} o
 * @returns {HTMLElement}
 */
export function emptyState(o) {
  return h(
    'div',
    { class: 'n-empty' },
    h('div', { class: 'n-empty-art' }, icon(o.icon)),
    h('p', { class: 'n-subtitle' }, o.title),
    o.body ? h('p', { class: 'n-empty-body' }, o.body) : null,
    o.action ?? null,
  );
}

/**
 * True when a key event comes from a place that types text (so page shortcuts must not run).
 * @param {EventTarget|null} target
 * @returns {boolean}
 */
export function isTypingTarget(target) {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true;
  if (target instanceof HTMLInputElement) {
    return !['checkbox', 'radio', 'button', 'range'].includes(target.type);
  }
  return false;
}

/**
 * Builds a Notions switch row: `<label class="n-choice">` with `input.n-switch[role=switch]`.
 * @param {{ label: string, icon?: string, checked: boolean, onChange: (on: boolean) => void }} o
 * @returns {{ el: HTMLElement, input: HTMLInputElement }}
 */
export function switchRow(o) {
  const input = /** @type {HTMLInputElement} */ (
    h('input', { class: 'n-switch', type: 'checkbox', role: 'switch' })
  );
  input.checked = o.checked;
  input.addEventListener('change', () => o.onChange(input.checked));
  const el = h(
    'label',
    { class: 'n-choice rv-switch-row' },
    h(
      'span',
      { class: 'n-choice-text' },
      h('span', { class: 'n-choice-label' }, o.icon ? icon(o.icon) : null, o.label),
    ),
    input,
  );
  return { el, input };
}
