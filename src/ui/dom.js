// @ts-check
/**
 * Tiny DOM builder (section 16.5 of docs/contracts.md). Attributes go through `setAttribute`,
 * `on*` keys become event listeners and text goes in as text nodes, so nothing here can turn a
 * string into markup.
 */

/** @typedef {Node|string|number|null|undefined|false|ReadonlyArray<Node|string|number|null|undefined|false>} Child */

/**
 * @param {string} tag
 * @param {Record<string, string|number|boolean|null|undefined|EventListener>} [attrs] `true` sets
 *   an empty attribute, `false`, `null` and `undefined` skip it. Keys that start with `on` take a
 *   listener (`onclick`, `oninput`).
 * @param {...Child} children
 * @returns {HTMLElement}
 */
export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs ?? {})) {
    if (value === false || value === null || value === undefined) continue;
    if (name.startsWith('on') && typeof value === 'function') {
      el.addEventListener(name.slice(2).toLowerCase(), /** @type {EventListener} */ (value));
    } else if (value === true) {
      el.setAttribute(name, '');
    } else {
      el.setAttribute(name, String(value));
    }
  }
  append(el, children);
  return el;
}

/**
 * Appends children (nodes, strings, numbers or nested arrays) to a parent.
 * @param {Node} parent
 * @param {ReadonlyArray<Child>} children
 */
export function append(parent, children) {
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    if (Array.isArray(child)) append(parent, child);
    else parent.appendChild(typeof child === 'object' ? /** @type {Node} */ (child) : document.createTextNode(String(child)));
  }
}

/**
 * Replaces everything inside `parent`.
 * @param {Element} parent
 * @param {...Child} children
 */
export function replaceChildrenOf(parent, ...children) {
  parent.replaceChildren();
  append(parent, children);
}
