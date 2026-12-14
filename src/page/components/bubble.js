// @ts-check
/**
 * The camera bubble (docs/product/screens.md 5): a mirrored round camera view that can be moved
 * (drag, arrow keys), resized (S, M, L; button or + and -) and hidden (button or H). The frame
 * that mounts it does the moving (through the page host) and the hiding (a command).
 */

import { attachTooltip, createLive, h, icon } from './ui.js';

/** @typedef {'S'|'M'|'L'} BubbleSize */

/** Diameters in CSS px (screens.md 5). */
export const BUBBLE_SIZES = Object.freeze({ S: 120, M: 180, L: 260 });
/** Room around the circle for its ring and the focus ring. */
export const BUBBLE_PAD = 10;
const MOVE_PX = 16;
const MOVE_BIG_PX = 64;
/** @type {BubbleSize[]} */
const ORDER = ['S', 'M', 'L'];
const SIZE_NAMES = { S: 'Small', M: 'Medium', L: 'Large' };

/**
 * @typedef {Object} BubbleOptions
 * @property {MediaStream|null} [stream]
 * @property {BubbleSize} [size]
 * @property {(size: BubbleSize) => void} [onResize]
 * @property {(dx: number, dy: number) => void} [onMove]
 * @property {() => void} [onHide]
 * @property {import('./ui.js').Live} [live]
 */

/**
 * @typedef {Object} BubbleHandle
 * @property {(stream: MediaStream|null) => void} setStream
 * @property {(size: BubbleSize) => void} setSize
 * @property {() => BubbleSize} getSize
 * @property {() => void} showUnavailable Shows "Camera not available." (the frame hides it later).
 * @property {HTMLElement} element
 * @property {() => void} destroy
 */

/**
 * @param {HTMLElement} root
 * @param {BubbleOptions} [o]
 * @returns {BubbleHandle}
 */
export function mountBubble(root, o = {}) {
  let size = o.size ?? 'M';
  const live = o.live ?? createLive(root);

  const video = /** @type {HTMLVideoElement} */ (
    h('video', { class: 'b3-cam-video', muted: true, autoplay: true, playsinline: true })
  );
  video.muted = true;
  const off = h('div', { class: 'b3-cam-off', hidden: true }, icon('camera-off', { size: 24 }));
  const tipLayer = h('div', { class: 'b3-cam-tips', 'aria-hidden': 'true' });

  /**
   * @param {HTMLElement} tip
   */
  const showTip = (tip) => {
    tipLayer.replaceChildren(tip);
  };

  const resizeButton = h('button', { type: 'button', 'aria-label': 'Change size' }, icon('fullscreen', { size: 16 }));
  const hideButton = h('button', { type: 'button', 'aria-label': 'Hide camera' }, icon('close', { size: 16 }));
  resizeButton.setAttribute('aria-keyshortcuts', '+ -');
  hideButton.setAttribute('aria-keyshortcuts', 'H');
  for (const [b, label] of /** @type {const} */ ([
    [resizeButton, 'Change size'],
    [hideButton, 'Hide camera'],
  ])) {
    attachTooltip(b, () => label, (tip) => {
      if (tip) showTip(tip);
      else tipLayer.replaceChildren();
    });
  }
  const controls = h('div', { class: 'n-cam-controls b3-cam-controls' }, resizeButton, hideButton);

  const circle = h(
    'div',
    {
      class: 'n-cam b3-cam',
      tabindex: '0',
      role: 'group',
      'aria-label': 'Camera bubble. Arrow keys move it, plus and minus resize it, H hides it.',
    },
    video,
    off,
    controls,
  );
  const wrap = h('div', { class: 'b3-cam-wrap' }, circle, tipLayer);
  root.append(wrap);

  function applySize() {
    const d = BUBBLE_SIZES[size];
    circle.style.setProperty('width', `${d}px`);
    circle.style.setProperty('height', `${d}px`);
    circle.dataset['size'] = size;
  }

  /** @param {BubbleSize} next @param {boolean} [announce] */
  function setSize(next, announce = false) {
    if (next === size) return;
    size = next;
    applySize();
    o.onResize?.(size);
    if (announce) live.polite(`Camera size ${SIZE_NAMES[size]}`);
  }

  /** @param {number} delta */
  function step(delta) {
    const i = Math.min(ORDER.length - 1, Math.max(0, ORDER.indexOf(size) + delta));
    setSize(ORDER[i] ?? size, true);
  }

  resizeButton.addEventListener('click', (e) => {
    e.stopPropagation();
    const next = ORDER[(ORDER.indexOf(size) + 1) % ORDER.length] ?? 'M';
    setSize(next, true);
  });
  hideButton.addEventListener('click', (e) => {
    e.stopPropagation();
    o.onHide?.();
  });

  circle.addEventListener('keydown', (e) => {
    if (e.target !== circle) return;
    const big = e.shiftKey ? MOVE_BIG_PX : MOVE_PX;
    /** @type {Record<string, [number, number]>} */
    const moves = {
      ArrowLeft: [-big, 0],
      ArrowRight: [big, 0],
      ArrowUp: [0, -big],
      ArrowDown: [0, big],
    };
    const m = moves[e.key];
    if (m) {
      e.preventDefault();
      o.onMove?.(m[0], m[1]);
      return;
    }
    if (e.key === '+' || e.key === '=' || e.key === 'Add') {
      e.preventDefault();
      step(1);
    } else if (e.key === '-' || e.key === '_' || e.key === 'Subtract') {
      e.preventDefault();
      step(-1);
    } else if (e.key === 'h' || e.key === 'H') {
      e.preventDefault();
      o.onHide?.();
    }
  });

  /** @type {{ id: number, x: number, y: number }|null} */
  let drag = null;
  circle.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || controls.contains(/** @type {Node} */ (e.target))) return;
    drag = { id: e.pointerId, x: e.screenX, y: e.screenY };
    circle.setPointerCapture(e.pointerId);
    circle.classList.add('b3-dragging');
    e.preventDefault();
  });
  circle.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const dx = e.screenX - drag.x;
    const dy = e.screenY - drag.y;
    if (dx === 0 && dy === 0) return;
    drag.x = e.screenX;
    drag.y = e.screenY;
    o.onMove?.(dx, dy);
  });
  const endDrag = () => {
    drag = null;
    circle.classList.remove('b3-dragging');
  };
  circle.addEventListener('pointerup', endDrag);
  circle.addEventListener('pointercancel', endDrag);

  /** @param {MediaStream|null} stream */
  function setStream(stream) {
    video.srcObject = stream;
    off.hidden = stream !== null;
    if (stream) void video.play().catch(() => undefined);
  }

  applySize();
  setStream(o.stream ?? null);

  return {
    setStream,
    setSize: (s) => setSize(s),
    getSize: () => size,
    showUnavailable() {
      setStream(null);
      const tip = h('div', { class: 'n-tooltip b3-tip', role: 'status' }, 'Camera not available.');
      showTip(tip);
    },
    element: wrap,
    destroy() {
      setStream(null);
      wrap.remove();
    },
  };
}
