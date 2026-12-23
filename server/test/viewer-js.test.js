// @ts-check
/** viewer.js: pure helpers, and its source rules (T-06: textContent only, no HTML sinks). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { formatTime, toBase64url, fromBase64url, normalizePassword, findPictureWidth, zoomPlan } from '../public/assets/v1/viewer.js';

const SRC = readFileSync(new URL('../public/assets/v1/viewer.js', import.meta.url), 'utf8');

test('formatTime', () => {
  assert.equal(formatTime(0), '0:00');
  assert.equal(formatTime(7000), '0:07');
  assert.equal(formatTime(177_000), '2:57');
  assert.equal(formatTime(3_723_000), '1:02:03');
});

/**
 * A stored picture: a page `css` px wide scaled to `natural` px, painted by a function of the page's
 * CSS px (4 x 4 samples for each picture px, so thin lines blend as they do in a real one).
 * @param {number} css @param {number} natural @param {number} height
 * @param {(x: number, y: number) => number[]} paint
 */
function picture(css, natural, height, paint) {
  const data = new Uint8ClampedArray(natural * height * 4);
  const k = css / natural;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < natural; x++) {
      const sum = [0, 0, 0];
      for (let s = 0; s < 16; s++) {
        const c = paint((x + ((s % 4) + 0.5) / 4) * k, (y + (Math.floor(s / 4) + 0.5) / 4) * k);
        for (let i = 0; i < 3; i++) sum[i] += c[i] / 16;
      }
      data.set([...sum, 255], (y * natural + x) * 4);
    }
  }
  return { data, width: natural, height };
}

const RING = [0x23, 0x57, 0xc4];
const BOX = { x: 520, y: 312, width: 180, height: 40 };

/** Paints the ring of step-images.js around a box, over another paint. @param {typeof BOX} b @param {(x: number, y: number) => number[]} under */
const withRing = (b, under) => (/** @type {number} */ x, /** @type {number} */ y) => {
  // Distance outside the box (negative inside): the ring's line is centred 4 px out.
  const d = Math.max(b.x - x, x - b.x - b.width, b.y - y, y - b.y - b.height);
  if (Math.abs(d - 4) <= 1.5) return RING;
  return Math.abs(d - 4) <= 2.5 ? [255, 255, 255] : under(x, y);
};
const plain = (/** @type {number[]} */ c) => () => c;

test('crop: the picture itself says how wide the window was; the same picture width from another window or zoom is not mistaken', () => {
  const white = plain([255, 255, 255]);
  // Step 1's window, plain and scaled down to 1600.
  assert.equal(findPictureWidth(picture(1440, 1440, 420, withRing(BOX, white)), BOX, 1440), 1440);
  assert.equal(findPictureWidth(picture(2560, 1600, 260, withRing(BOX, white)), BOX, 2560), 2560);
  // Case A: step 1 at 2560, this step at 2048: both pictures are 1600 wide.
  assert.equal(findPictureWidth(picture(2048, 1600, 320, withRing(BOX, white)), BOX, 2560), 2048);
  // Case B: step 1 at 1440, this site at 80% zoom (1800 px of page in a picture of 1280).
  assert.equal(findPictureWidth(picture(1800, 1280, 300, withRing(BOX, white)), BOX, 1440), 1800);
  // A smaller window later: the picture is at CSS size.
  assert.equal(findPictureWidth(picture(1000, 1000, 420, withRing(BOX, white)), BOX, 1440), 1000);
  // A width that is not one of those tried: no crop, never a wrong one.
  assert.equal(findPictureWidth(picture(2300, 1600, 300, withRing(BOX, white)), BOX, 1440), null);
  // No ring at all.
  assert.equal(findPictureWidth(picture(1440, 1440, 420, white), BOX, 1440), null);
});

test('crop: the ring is found on dark and blue pages, around a small target, and when an edge of the picture cuts it off', () => {
  const pages = { dark: [13, 17, 23], navy: [11, 31, 77], ring: RING };
  for (const [name, color] of Object.entries(pages)) {
    assert.equal(findPictureWidth(picture(1440, 1440, 420, withRing(BOX, plain(color))), BOX, 1440), 1440, name);
    assert.equal(findPictureWidth(picture(2560, 1600, 260, withRing(BOX, plain(color))), BOX, 2560), 2560, `${name}, scaled down`);
  }
  for (const b of [{ x: 300, y: 200, width: 13, height: 13 }, { x: 0, y: 84, width: 200, height: 36 }, { x: 1360, y: 0, width: 80, height: 48 }, { x: 1400, y: 400, width: 120, height: 32 }]) {
    assert.equal(findPictureWidth(picture(1440, 1440, 420, withRing(b, plain([255, 255, 255]))), b, 1440), 1440, JSON.stringify(b));
  }
});

test('crop: blue buttons, panels and outlines of the ring color elsewhere on the page are not taken for the ring', () => {
  const inside = (/** @type {number} */ x, /** @type {number} */ y, /** @type {number} */ grow) =>
    x > BOX.x - grow && x < BOX.x + BOX.width + grow && y > BOX.y - grow && y < BOX.y + BOX.height + grow;
  /** @type {Record<string, (x: number, y: number) => number[]>} */
  const pages = {
    'a blue page': plain(RING),
    'a blue button on the element': (x, y) => (inside(x, y, 0) ? RING : [255, 255, 255]),
    'a blue button that ends where the ring would be': (x, y) => (inside(x, y, 5) ? RING : [255, 255, 255]),
    'blue rows': (_x, y) => (y % 40 < 20 ? RING : [255, 255, 255]),
    'blue grid lines': (x, y) => (x % 90 < 3 || y % 36 < 3 ? RING : [255, 255, 255]),
    'an outline closer in': (x, y) => (inside(x, y, 1) && !inside(x, y, -2) ? RING : [255, 255, 255]),
  };
  for (const [name, paint] of Object.entries(pages)) {
    for (const [css, natural, h] of [[1440, 1440, 420], [2560, 1600, 260]]) assert.equal(findPictureWidth(picture(css, natural, h, paint), BOX, css), null, `${name}, ${css}`);
    // With the real ring there too, at a scale that is not step 1's, only the real one counts.
    assert.equal(findPictureWidth(picture(2048, 1600, 320, withRing(BOX, paint)), BOX, 2560), 2048, `${name}, with the ring`);
  }
});

test('crop: around the element, inside the picture, 12 px text at 7 pt or more, never wider than the step', () => {
  const views = [[1440, 900], [1000, 1000], [800, 1250], [2560, 1250], [3440, 1440], [390, 844]];
  for (const [width, height] of views) {
    for (const [x, y] of [[0, 0], [width - 60, 0], [0, height - 30], [width - 60, height - 30], [width / 2, height / 2], [-20, 40]]) {
      for (const w of [60, 380, 900]) {
        const plan = zoomPlan({ x, y, width: w, height: 30 }, { width, height });
        const at = `${w} px wide at ${x},${y} in ${width}x${height}`;
        if (!plan) assert.fail(at);
        const { region: r, out, full } = plan;
        assert.ok(r.x >= 0 && r.y >= 0 && r.x + r.width <= width + 0.01 && r.y + r.height <= height + 0.01, `${at}: inside`);
        assert.ok((12 * out.width * 0.75) / r.width >= 7 && Math.abs(out.width / r.width - out.height / r.height) < 1e-9, `${at}: size and shape`);
        assert.ok((plan.under ? Math.max(full.width, out.width) : full.width + 8 + out.width) <= 636.01, `${at}: fits`);
        assert.ok(plan.under ? full.height + 8 + out.height <= 450 : Math.max(full.height, out.height) <= 301, `${at}: height`);
        const seen = { x: Math.max(0, x), y: Math.max(0, y) };
        assert.ok(seen.x >= r.x && seen.x < r.x + r.width && seen.y >= r.y && seen.y + Math.min(30, height - seen.y) <= r.y + r.height, `${at}: shows the element`);
      }
    }
  }
  assert.equal(zoomPlan({ x: 100, y: 100, width: 100, height: 30 }, { width: 1440, height: 900 })?.under, false);
  assert.equal(zoomPlan({ x: 100, y: 100, width: 900, height: 30 }, { width: 1440, height: 900 })?.under, true);
});

test('crop: none when the element is outside, covers half the picture, has no size, or the picture is readable as it is', () => {
  const view = { width: 1440, height: 900 };
  assert.equal(zoomPlan({ x: 1500, y: 10, width: 50, height: 20 }, view), null);
  assert.equal(zoomPlan({ x: 10, y: -50, width: 50, height: 50 }, view), null);
  assert.equal(zoomPlan({ x: 0, y: 0, width: 1440, height: 450 }, view), null);
  assert.equal(zoomPlan({ x: NaN, y: NaN, width: NaN, height: NaN }, view), null);
  assert.equal(zoomPlan({ x: 10, y: 10, width: 50, height: 20 }, { width: 700, height: 400 }), null);
});

test('base64url round trip', () => {
  const b = new Uint8Array([0, 1, 250, 251, 252, 253, 254, 255]);
  assert.equal(toBase64url(b), 'AAH6-_z9_v8');
  assert.deepEqual(fromBase64url(toBase64url(b)), b);
});

test('normalizePassword matches contracts 13.2', () => {
  assert.equal(normalizePassword('  K7M2-X9QP-4TFA '), 'k7m2x9qp4tfa');
});

test('T-06 viewer.js uses no HTML sinks and builds text with textContent / text nodes only', () => {
  const code = SRC.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  assert.doesNotMatch(code, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|DOMParser|createContextualFragment|srcdoc|\beval\b|new\s+Func(?:tion)/);
  assert.match(code, /textContent/);
  assert.match(code, /createTextNode/);
  // Posts only the derived key: the password field has no name and is cleared before submit.
  assert.match(code, /keyInput\.value = await deriveKey\(/);
  assert.match(code, /input\.value = '';\s*form\.submit\(\)/);
});
