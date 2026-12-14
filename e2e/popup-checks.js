// @ts-check
/**
 * Page checks shared by the B4 specs: text contrast (WCAG 2.2 AA), visible focus rings, and axe
 * (vendored in e2e/vendor, never shipped).
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** @typedef {import('@playwright/test').Page} Page */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const AXE_SOURCE = fs.readFileSync(path.join(HERE, 'vendor', 'axe.min.js'), 'utf8');

/**
 * Runs axe on the page.
 * @param {Page} page
 * @returns {Promise<{ id: string, impact: string, nodes: string[] }[]>} Serious and critical violations.
 */
export async function axeViolations(page) {
  // CDP evaluation is not blocked by the page's CSP, so the vendored script runs without an inline tag.
  await page.evaluate(AXE_SOURCE);
  return page.evaluate(async () => {
    const axe = /** @type {any} */ (window).axe;
    const result = await axe.run(document, { resultTypes: ['violations'] });
    return result.violations
      .filter((/** @type {any} */ v) => v.impact === 'serious' || v.impact === 'critical')
      .map((/** @type {any} */ v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.map((/** @type {any} */ n) => n.target.join(' ')) }));
  });
}

/**
 * Text that is below its contrast minimum: 4.5:1, or 3:1 for large text (24 px, or 18.66 px bold).
 * Disabled and faded controls are exempt (WCAG 1.4.3), as is text on photos.
 * @param {Page} page
 * @returns {Promise<{ text: string, ratio: number, need: number, selector: string }[]>}
 */
export function contrastFailures(page) {
  return page.evaluate(() => {
    /** @param {string} css @returns {[number, number, number, number]} */
    const parse = (css) => {
      const m = css.match(/rgba?\(([^)]+)\)/);
      if (!m || !m[1]) return [0, 0, 0, 0];
      const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number);
      return [p[0] ?? 0, p[1] ?? 0, p[2] ?? 0, p[3] ?? 1];
    };
    /** @param {number[]} c */
    const lum = (c) => {
      const f = (/** @type {number} */ v) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
      };
      return 0.2126 * f(c[0] ?? 0) + 0.7152 * f(c[1] ?? 0) + 0.0722 * f(c[2] ?? 0);
    };
    /** @param {Element} el @returns {number[]|null} */
    const backdrop = (el) => {
      /** @type {Element[]} */
      const chain = [];
      for (let e = /** @type {Element|null} */ (el); e; e = e.parentElement) chain.unshift(e);
      let rgb = [255, 255, 255];
      for (const e of chain) {
        const style = getComputedStyle(e);
        if (style.backgroundImage !== 'none' && !style.backgroundImage.includes('gradient')) return null;
        const [r, g, b, a] = parse(style.backgroundColor);
        if (a > 0) rgb = [r * a + (rgb[0] ?? 0) * (1 - a), g * a + (rgb[1] ?? 0) * (1 - a), b * a + (rgb[2] ?? 0) * (1 - a)];
      }
      return rgb;
    };
    /** @type {{ text: string, ratio: number, need: number, selector: string }[]} */
    const bad = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = (node.nodeValue ?? '').trim();
      const el = node.parentElement;
      if (!text || !el) continue;
      if (el.closest('.n-vh, [hidden], script, style, option')) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      let faded = false;
      for (let e = /** @type {Element|null} */ (el); e; e = e.parentElement) {
        if (Number(getComputedStyle(e).opacity) < 1 || /** @type {any} */ (e).disabled) faded = true;
        if (e.getAttribute('aria-disabled') === 'true') faded = true;
      }
      if (faded) continue;
      const style = getComputedStyle(el);
      const back = backdrop(el);
      if (!back) continue;
      const [r, g, b, a] = parse(style.color);
      const fg = [r * a + back[0] * (1 - a), g * a + back[1] * (1 - a), b * a + back[2] * (1 - a)];
      const l1 = lum(fg);
      const l2 = lum(back);
      const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
      const size = parseFloat(style.fontSize);
      const large = size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 600);
      const need = large ? 3 : 4.5;
      if (ratio < need) bad.push({ text: text.slice(0, 40), ratio: Math.round(ratio * 100) / 100, need, selector: el.className ? `${el.tagName.toLowerCase()}.${String(el.className).split(' ')[0]}` : el.tagName.toLowerCase() });
    }
    return bad;
  });
}

/**
 * Tabs through the page and checks that every focused element shows a ring of at least 2 px.
 * @param {Page} page
 * @param {number} [max]
 * @returns {Promise<{ name: string, outlineWidth: string }[]>} The elements without a visible ring.
 */
export async function focusRingFailures(page, max = 30) {
  /** @type {{ name: string, outlineWidth: string }[]} */
  const bad = [];
  for (let i = 0; i < max; i++) {
    await page.keyboard.press('Tab');
    const info = await page.evaluate(() => {
      const el = document.activeElement;
      if (!el || el === document.body) return null;
      const s = getComputedStyle(el);
      const box = s.boxShadow !== 'none';
      return { name: `${el.tagName.toLowerCase()} ${el.getAttribute('aria-label') ?? el.textContent?.trim().slice(0, 30) ?? ''}`, width: s.outlineWidth, style: s.outlineStyle, box };
    });
    if (!info) break;
    const ok = (info.style !== 'none' && parseFloat(info.width) >= 2) || info.box;
    if (!ok) bad.push({ name: info.name, outlineWidth: info.width });
  }
  return bad;
}
