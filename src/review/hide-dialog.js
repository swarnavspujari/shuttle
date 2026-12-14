// @ts-check
/**
 * "Hide part of the screenshot" (screens.md 6.5): draw rectangles on a step screenshot, then the
 * areas are pixelated and blurred and the stored file is replaced (pattern-format 3.4: 16
 * device-px blocks, then a 6 px box blur; the original pixels are not kept).
 *
 * Keyboard: "Add area" puts a 120 x 60 area in the centre; arrows move the focused area,
 * Shift+arrows resize it; each area has "Remove" in the list.
 */

import { ui } from './deps.js';
import { clamp } from './pure.js';
import { button } from './widgets.js';

const { h } = ui;
const BLOCK = 16;
const BLUR_PX = 6;

/** @typedef {{ x: number, y: number, width: number, height: number }} Rect */

/**
 * Pixelates and blurs `rects` (image pixels) of `bitmap` and returns the WebP file.
 * @param {ImageBitmap} bitmap
 * @param {Rect[]} rects
 * @returns {Promise<Blob>}
 */
export async function blurAreas(bitmap, rects) {
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const ctx = /** @type {OffscreenCanvasRenderingContext2D} */ (canvas.getContext('2d'));
  ctx.drawImage(bitmap, 0, 0);
  for (const r of rects) {
    const x = clamp(Math.floor(r.x), 0, bitmap.width);
    const y = clamp(Math.floor(r.y), 0, bitmap.height);
    const w = clamp(Math.ceil(r.width), 0, bitmap.width - x);
    const hgt = clamp(Math.ceil(r.height), 0, bitmap.height - y);
    if (w === 0 || hgt === 0) continue;
    const img = ctx.getImageData(x, y, w, hgt);
    const px = img.data;
    for (let by = 0; by < hgt; by += BLOCK) {
      for (let bx = 0; bx < w; bx += BLOCK) {
        const bw = Math.min(BLOCK, w - bx);
        const bh = Math.min(BLOCK, hgt - by);
        let rs = 0;
        let gs = 0;
        let bs = 0;
        for (let yy = 0; yy < bh; yy++) {
          for (let xx = 0; xx < bw; xx++) {
            const i = ((by + yy) * w + (bx + xx)) * 4;
            rs += px[i] ?? 0;
            gs += px[i + 1] ?? 0;
            bs += px[i + 2] ?? 0;
          }
        }
        const n = bw * bh;
        for (let yy = 0; yy < bh; yy++) {
          for (let xx = 0; xx < bw; xx++) {
            const i = ((by + yy) * w + (bx + xx)) * 4;
            px[i] = rs / n;
            px[i + 1] = gs / n;
            px[i + 2] = bs / n;
            px[i + 3] = 255;
          }
        }
      }
    }
    ctx.putImageData(img, x, y);
    // Box-like blur of the pixelated area, clipped to it.
    const blurred = new OffscreenCanvas(w, hgt);
    const bctx = /** @type {OffscreenCanvasRenderingContext2D} */ (blurred.getContext('2d'));
    bctx.filter = `blur(${BLUR_PX / 2}px)`;
    bctx.drawImage(canvas, x - BLUR_PX, y - BLUR_PX, w + 2 * BLUR_PX, hgt + 2 * BLUR_PX, -BLUR_PX, -BLUR_PX, w + 2 * BLUR_PX, hgt + 2 * BLUR_PX);
    ctx.drawImage(blurred, x, y);
  }
  let blob = await canvas.convertToBlob({ type: 'image/webp', quality: 0.82 });
  if (blob.size > 1024 * 1024) blob = await canvas.convertToBlob({ type: 'image/webp', quality: 0.6 });
  return blob;
}

/**
 * Opens the dialog.
 * @param {{ image: Blob, returnFocus: HTMLElement }} o
 * @returns {Promise<Rect[]|null>} The areas in image pixels, or null when cancelled.
 */
export async function openHideDialog(o) {
  const bitmap = await createImageBitmap(o.image);
  const url = URL.createObjectURL(o.image);
  /** @type {(Rect & { el: HTMLElement })[]} */
  const areas = [];

  const img = /** @type {HTMLImageElement} */ (h('img', { class: 'rv-hide-img', src: url, alt: '', draggable: 'false' }));
  const stage = h('div', { class: 'rv-hide-stage' }, img);
  const listEl = h('ul', { class: 'rv-hide-list', 'aria-label': 'Areas to hide' });
  const titleId = `hide-${Math.random().toString(36).slice(2)}`;
  const addBtn = button({ label: 'Add area', icon: 'plus', size: 'sm', onClick: () => addCentered() });
  const applyBtn = button({ label: 'Hide these areas', variant: 'primary' });
  const cancelBtn = button({ label: 'Cancel' });
  const dialog = /** @type {HTMLDialogElement} */ (
    h(
      'dialog',
      { class: 'n-dialog rv-hide-dialog', 'aria-labelledby': titleId },
      h(
        'div',
        { class: 'n-dialog-body' },
        h('h2', { class: 'n-subtitle', id: titleId }, 'Hide part of the screenshot'),
        h('p', { class: 'n-muted' }, 'Drag over the parts to hide. Arrow keys move an area; Shift and arrows change its size.'),
        stage,
        h('div', { class: 'rv-hide-tools' }, addBtn, listEl),
      ),
      h('div', { class: 'n-dialog-actions' }, cancelBtn, applyBtn),
    )
  );
  document.body.append(dialog);

  /** Image pixels per displayed CSS pixel. */
  const scale = () => bitmap.width / Math.max(img.clientWidth, 1);

  const renderArea = (/** @type {Rect & { el: HTMLElement }} */ a) => {
    const s = scale();
    a.el.style.left = `${a.x / s}px`;
    a.el.style.top = `${a.y / s}px`;
    a.el.style.width = `${a.width / s}px`;
    a.el.style.height = `${a.height / s}px`;
  };

  const renderList = () => {
    listEl.replaceChildren(
      ...areas.map((a, i) => {
        a.el.setAttribute('aria-label', `Area ${i + 1}`);
        return h(
          'li',
          { class: 'rv-hide-item' },
          h('span', {}, `Area ${i + 1}`),
          button({ label: 'Remove', variant: 'quiet', size: 'sm', onClick: () => remove(a) }),
        );
      }),
    );
  };

  /** @param {Rect} r */
  const add = (r) => {
    const el = h('div', { class: 'rv-hide-area', tabindex: '0', role: 'img' });
    const area = { ...r, el };
    el.addEventListener('keydown', (e) => {
      const stepPx = 4 * scale();
      let dx = 0;
      let dy = 0;
      if (e.key === 'ArrowLeft') dx = -stepPx;
      else if (e.key === 'ArrowRight') dx = stepPx;
      else if (e.key === 'ArrowUp') dy = -stepPx;
      else if (e.key === 'ArrowDown') dy = stepPx;
      else if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        remove(area);
        return;
      } else return;
      e.preventDefault();
      if (e.shiftKey) {
        area.width = clamp(area.width + dx, 8, bitmap.width - area.x);
        area.height = clamp(area.height + dy, 8, bitmap.height - area.y);
      } else {
        area.x = clamp(area.x + dx, 0, bitmap.width - area.width);
        area.y = clamp(area.y + dy, 0, bitmap.height - area.height);
      }
      renderArea(area);
    });
    stage.append(el);
    areas.push(area);
    renderArea(area);
    renderList();
    return area;
  };
  /** @param {Rect & { el: HTMLElement }} a */
  const remove = (a) => {
    a.el.remove();
    areas.splice(areas.indexOf(a), 1);
    renderList();
    addBtn.focus();
  };
  const addCentered = () => {
    const s = scale();
    const width = Math.min(120 * s, bitmap.width);
    const height = Math.min(60 * s, bitmap.height);
    add({ x: (bitmap.width - width) / 2, y: (bitmap.height - height) / 2, width, height }).el.focus();
  };

  stage.addEventListener('pointerdown', (e) => {
    if (e.target !== img) return;
    e.preventDefault();
    const box = img.getBoundingClientRect();
    const s = scale();
    const x0 = (e.clientX - box.left) * s;
    const y0 = (e.clientY - box.top) * s;
    const area = add({ x: x0, y: y0, width: 1, height: 1 });
    stage.setPointerCapture(e.pointerId);
    /** @param {PointerEvent} ev */
    const move = (ev) => {
      const x1 = clamp((ev.clientX - box.left) * s, 0, bitmap.width);
      const y1 = clamp((ev.clientY - box.top) * s, 0, bitmap.height);
      area.x = Math.min(x0, x1);
      area.y = Math.min(y0, y1);
      area.width = Math.abs(x1 - x0);
      area.height = Math.abs(y1 - y0);
      renderArea(area);
    };
    const up = () => {
      stage.removeEventListener('pointermove', move);
      stage.removeEventListener('pointerup', up);
      if (area.width < 4 || area.height < 4) remove(area);
    };
    stage.addEventListener('pointermove', move);
    stage.addEventListener('pointerup', up);
  });

  const resize = new ResizeObserver(() => areas.forEach(renderArea));
  resize.observe(img);

  return new Promise((resolve) => {
    /** @type {Rect[]|null} */
    let result = null;
    cancelBtn.addEventListener('click', () => dialog.close());
    applyBtn.addEventListener('click', () => {
      result = areas.map(({ x, y, width, height }) => ({ x, y, width, height }));
      dialog.close();
    });
    dialog.addEventListener('close', () => {
      resize.disconnect();
      dialog.remove();
      URL.revokeObjectURL(url);
      bitmap.close();
      o.returnFocus.focus();
      resolve(result && result.length > 0 ? result : null);
    });
    dialog.showModal();
    addBtn.focus();
  });
}
