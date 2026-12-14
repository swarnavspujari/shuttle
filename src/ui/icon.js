// @ts-check
/**
 * An icon from the design system: `<span class="n-icon n-i-{name}">` (a CSS mask of
 * `icons/{name}.svg`). Decorative by default; with a label it is an image with that name.
 */

/**
 * @param {string} name File name of the icon without `.svg`.
 * @param {{ label?: string, size?: 16|20|24 }} [opts]
 * @returns {HTMLSpanElement}
 */
export function icon(name, opts = {}) {
  const el = document.createElement('span');
  const size = opts.size === 16 ? ' n-icon-16' : opts.size === 24 ? ' n-icon-24' : '';
  el.className = `n-icon n-i-${name}${size}`;
  if (opts.label) {
    el.setAttribute('role', 'img');
    el.setAttribute('aria-label', opts.label);
  } else {
    el.setAttribute('aria-hidden', 'true');
  }
  return el;
}
