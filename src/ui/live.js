// @ts-check
/**
 * One polite and one assertive live region per page (screens.md 0.4). Call `mountLiveRegions()`
 * once when the page loads, so screen readers know the regions before the first message.
 */

/** @type {{ polite: HTMLElement, assertive: HTMLElement }|null} */
let regions = null;

/** @returns {{ polite: HTMLElement, assertive: HTMLElement }} */
export function mountLiveRegions() {
  if (regions && regions.polite.isConnected) return regions;
  const make = (/** @type {'status'|'alert'} */ role, /** @type {'polite'|'assertive'} */ live) => {
    const el = document.createElement('div');
    el.className = 'n-vh';
    el.setAttribute('role', role);
    el.setAttribute('aria-live', live);
    el.setAttribute('aria-atomic', 'true');
    el.dataset['live'] = live;
    document.body.append(el);
    return el;
  };
  regions = { polite: make('status', 'polite'), assertive: make('alert', 'assertive') };
  return regions;
}

/**
 * Says something to screen readers. The same text twice in a row is said twice.
 * @param {string} text
 * @param {{ assertive?: boolean }} [opts]
 */
export function announce(text, opts = {}) {
  const { polite, assertive } = mountLiveRegions();
  const region = opts.assertive ? assertive : polite;
  region.textContent = '';
  setTimeout(() => {
    region.textContent = text;
  }, 40);
}
