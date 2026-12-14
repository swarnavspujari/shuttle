// @ts-check
/**
 * Small DOM helpers for the in-page frames and the control window.
 *
 * INTERIM SEAM: contracts.md 16.5 and 16.6 name `h` (`src/ui/dom.js`), `icon` (`src/ui/icon.js`)
 * and `formatClock` (`src/lib/time.js`), which other builders provide and which did not exist
 * when these components were written. The versions here follow the same signatures; after the
 * merge, replace them with re-exports. The live regions stay here: a frame is its own document
 * and needs its own polite and assertive region.
 */

import { MSG, TARGET, isSessionId } from '../../shared/protocol.js';
import { send } from '../../shared/messaging.js';

/**
 * @param {string} tag
 * @param {Record<string, string|boolean|EventListener|null|undefined>} [attrs] `on*` keys become
 *   listeners; `true` sets an empty attribute; `false`, null and undefined are skipped.
 * @param {...(Node|string|null|undefined|false)} children Strings become text nodes.
 * @returns {HTMLElement}
 */
export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === false || value === null || value === undefined) continue;
    if (key.startsWith('on') && typeof value === 'function') {
      el.addEventListener(key.slice(2), value);
    } else if (value === true) {
      el.setAttribute(key, '');
    } else {
      el.setAttribute(key, String(value));
    }
  }
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    el.append(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return el;
}

/**
 * @param {string} name Icon name (`icons/<name>.svg`, used as a mask).
 * @param {{ label?: string, size?: 16|20|24 }} [opts]
 * @returns {HTMLSpanElement}
 */
export function icon(name, opts = {}) {
  const el = document.createElement('span');
  el.className = `n-icon n-i-${name}`;
  if (opts.size === 16) el.classList.add('n-icon-16');
  if (opts.size === 24) el.classList.add('n-icon-24');
  if (opts.label) {
    el.setAttribute('role', 'img');
    el.setAttribute('aria-label', opts.label);
  } else {
    el.setAttribute('aria-hidden', 'true');
  }
  return el;
}

/**
 * "02:14" under an hour, "1:02:14" from an hour (the pill's timer).
 * @param {number} ms
 * @returns {string}
 */
export function formatClock(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const mm = String(minutes).padStart(2, '0');
  const ss = String(seconds).padStart(2, '0');
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

/**
 * @typedef {Object} Live
 * @property {(text: string) => void} polite
 * @property {(text: string) => void} assertive
 */

/**
 * One polite and one assertive live region in this document (screens.md 0.4).
 * @param {HTMLElement} [parent]
 * @returns {Live}
 */
export function createLive(parent = document.body) {
  const polite = h('div', { class: 'n-vh', 'aria-live': 'polite', 'aria-atomic': 'true' });
  const assertive = h('div', {
    class: 'n-vh',
    'aria-live': 'assertive',
    'aria-atomic': 'true',
  });
  parent.append(polite, assertive);
  /** @param {HTMLElement} region @param {string} text */
  const say = (region, text) => {
    region.textContent = '';
    // A new text node in a later task makes screen readers read the same text again.
    setTimeout(() => {
      region.textContent = text;
    }, 50);
  };
  return { polite: (t) => say(polite, t), assertive: (t) => say(assertive, t) };
}

/**
 * Shows a tooltip for `target` while it is hovered or focused. The tooltip text equals the
 * control's accessible name (screens.md 0.4) and is hidden from screen readers (the name is
 * already read).
 * @param {HTMLElement} target
 * @param {() => string} text
 * @param {(tip: HTMLElement|null, target: HTMLElement) => void} place Shows (tip) or removes (null).
 */
export function attachTooltip(target, text, place) {
  /** @type {HTMLElement|null} */
  let tip = null;
  const show = () => {
    if (tip) return;
    tip = h('div', { class: 'n-tooltip b3-tip', 'aria-hidden': 'true' }, text());
    place(tip, target);
  };
  const hide = () => {
    if (!tip) return;
    tip = null;
    place(null, target);
  };
  target.addEventListener('pointerenter', show);
  target.addEventListener('pointerleave', () => {
    if (document.activeElement !== target || !target.matches(':focus-visible')) hide();
  });
  target.addEventListener('focus', () => {
    if (target.matches(':focus-visible')) show();
  });
  target.addEventListener('blur', hide);
  target.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && tip) {
      hide();
      e.stopPropagation();
    }
  });
}

/**
 * Asks the page host to resize or move this frame (contracts.md 5.3). The request goes through
 * the service worker (`sw/frame-layout`), never through the page's window, so the page can
 * neither read nor forge it. Only numbers travel.
 * @param {string} sessionId From `sessionFromSw`.
 * @param {{ kind: 'size', width: number, height: number } | { kind: 'move', dx: number, dy: number } | { kind: 'focus-page' }} m
 */
export function tellHost(sessionId, m) {
  /** @param {number} n */
  const r = (n) => Math.round(Math.min(4000, Math.max(-4000, n)));
  /** @type {{ op: 'size'|'move'|'focus-page', x: number, y: number }} */
  let fields;
  if (m.kind === 'size') fields = { op: 'size', x: r(Math.max(0, m.width)), y: r(Math.max(0, m.height)) };
  else if (m.kind === 'move') fields = { op: 'move', x: r(m.dx), y: r(m.dy) };
  else fields = { op: 'focus-page', x: 0, y: 0 };
  void send(TARGET.SW, MSG.FRAME_LAYOUT, { sessionId, ...fields }).catch(() => undefined);
}

/**
 * Asks the service worker which session this frame serves (`sw/frame-hello`). It answers with the
 * live session id only for a Shuttle frame inside the recorded tab's page host; anywhere else
 * (another tab, a top-level tab, a page that embeds the frame) it answers null and the frame
 * stays inert.
 * @returns {Promise<string|null>}
 */
export async function sessionFromSw() {
  if (window.parent === window) return null;
  try {
    const reply = await send(TARGET.SW, MSG.FRAME_HELLO, {});
    return isSessionId(reply['sessionId']) ? reply['sessionId'] : null;
  } catch {
    return null;
  }
}

/**
 * Guards the pill's destructive controls against clicks on a control the person cannot see
 * (contracts.md 5.3, clickjacking: the page may set `opacity: 0` or a filter on `<html>`, or cover
 * the frame). Where IntersectionObserver v2 is supported, a pointer click counts only while the
 * control is reported visible (`isVisible`: unoccluded, no opacity, filter or transform effect);
 * elsewhere it must at least be trusted. Keyboard activation (a trusted click with `detail` 0)
 * always counts: the page cannot move focus to a control inside the frame.
 * @returns {{ watch: (el: Element) => void, allows: (e: Event) => boolean }}
 */
export function visibilityGuard() {
  const supported =
    typeof IntersectionObserver === 'function' &&
    typeof IntersectionObserverEntry === 'function' &&
    'isVisible' in IntersectionObserverEntry.prototype;
  /** @type {WeakMap<Element, boolean>} */
  const visible = new WeakMap();
  const observer = supported
    ? new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            visible.set(entry.target, /** @type {any} */ (entry).isVisible === true);
          }
        },
        /** @type {IntersectionObserverInit} */ (
          /** @type {unknown} */ ({ threshold: [1], trackVisibility: true, delay: 100 })
        ),
      )
    : null;
  return {
    watch: (el) => observer?.observe(el),
    allows: (e) => {
      if (!e.isTrusted) return false;
      if (e instanceof MouseEvent && e.detail === 0) return true;
      if (!observer) return true;
      const target = e.currentTarget instanceof Element ? e.currentTarget : null;
      return target !== null && visible.get(target) === true;
    },
  };
}

/** @returns {boolean} */
export function reducedMotion() {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}
