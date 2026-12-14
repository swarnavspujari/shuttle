// @ts-check
import { BUBBLE_DIAMETER } from '../shared/constants.js';

/**
 * Camera bubble geometry (contracts 4.1 and screens 5). Pure arithmetic on numbers.
 */

/** Diameter in CSS px of the bubble in tab mode (screens 5). */
export const TAB_BUBBLE_DIAMETER = Object.freeze({ S: 120, M: 180, L: 260 });

/** Margin around the bubble in screen mode, as a share of the frame height. */
const MARGIN = 0.03;

/**
 * Where the bubble is drawn in a screen-mode frame: diameter by size (14%, 20% or 28% of the
 * height), a margin of 3% of the height from the chosen corner.
 * @param {number} frameW
 * @param {number} frameH
 * @param {{ corner: 'top-left'|'top-right'|'bottom-left'|'bottom-right', size: 'S'|'M'|'L' }} layout
 * @returns {{ x: number, y: number, d: number }} Top-left of the circle's square, integers.
 */
export function bubbleRect(frameW, frameH, { corner, size }) {
  const d = Math.round(frameH * BUBBLE_DIAMETER[size]);
  const margin = Math.round(frameH * MARGIN);
  const x = corner.endsWith('left') ? margin : frameW - margin - d;
  const y = corner.startsWith('top') ? margin : frameH - margin - d;
  return { x, y, d };
}

/**
 * Keeps the tab-mode bubble fully inside the viewport. Positions count from the bottom-left
 * corner, like `chrome.storage.local.bubble`.
 * @param {{ x: number, y: number }} pos
 * @param {{ width: number, height: number }} viewport
 * @param {'S'|'M'|'L'} size
 * @returns {{ x: number, y: number }}
 */
export function clampBubble(pos, viewport, size) {
  const d = TAB_BUBBLE_DIAMETER[size];
  const maxX = Math.max(0, viewport.width - d);
  const maxY = Math.max(0, viewport.height - d);
  return {
    x: Math.min(Math.max(Math.round(pos.x), 0), maxX),
    y: Math.min(Math.max(Math.round(pos.y), 0), maxY),
  };
}
