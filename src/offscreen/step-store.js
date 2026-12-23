// @ts-check
/**
 * Step intake (contracts 5.4, pattern-format 1.2 and 2): `off/step-add` from the service worker
 * becomes a stored step. Selectors are ranked, the instruction written, steps merged by the
 * pattern-format rules, the screenshot blurred and stored, and the session's step count updated.
 * Values arrive already hidden by the page script, and every event is checked again here with the
 * same rules (`recheckStepEvent`); a hidden value is never stored. A capture is blurred as soon
 * as it arrives, with the rectangles worked out for it; only the blurred image is kept for reuse.
 */

import { MAX_STEPS } from '../shared/constants.js';
import { newStepId } from '../shared/lib.js';
import { stepTimes } from '../shared/state.js';
import { mergeSteps, writeInstruction } from '../lib/instructions.js';
import { cleanUrl, recheckStepEvent, urlPattern } from '../lib/redact.js';
import { candidateLeaks, rankSelectors } from '../lib/selectors.js';
import * as db from '../store/db.js';
import * as opfs from '../store/opfs.js';
import { blurCapture, makeStepImage } from './step-images.js';
import * as session from './session.js';

/** @typedef {import('../shared/types.js').StepEvent} StepEvent */
/** @typedef {import('../shared/types.js').StepRecord} StepRecord */

/**
 * The last tab capture, already blurred with its own rectangles, for events that reuse it
 * (captures are at most 2 a second). The raw capture is never kept.
 * @type {{ sessionId: string, image: ImageBitmap, viewport: { width: number, height: number }, atMs: number }|null}
 */
let lastShot = null;

/** @param {{ sessionId: string, image: ImageBitmap, viewport: { width: number, height: number }, atMs: number }|null} next */
function setLastShot(next) {
  lastShot?.image.close();
  lastShot = next;
}

/** @param {string} dataUrl @returns {Blob} */
function pngOf(dataUrl) {
  const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: 'image/png' });
}

/**
 * @param {StepEvent['page']} page
 * @returns {{ url: string, urlPattern: string, title: string }}
 */
function pageInfo(page) {
  const url = cleanUrl(page.url);
  return { url, urlPattern: urlPattern(url), title: page.title.slice(0, 200) };
}

/**
 * @typedef {{ sessionId: string, event: StepEvent, screenshot: string|null, reuseLast: boolean,
 *   shotRects: { x: number, y: number, width: number, height: number }[]|null,
 *   shotViewport: { width: number, height: number, devicePixelRatio: number }|null,
 *   shotAt: number|null, noPicture: boolean }} StepAdd
 */

/**
 * `off/step-add`.
 * @param {StepAdd} msg
 * @returns {Promise<{ index: number }>} 1-based position of the step, or -1 when merged or dropped.
 */
export function addStep(msg) {
  const run = queue.then(() => storeStep(msg));
  queue = run.then(() => undefined, () => undefined);
  return run;
}

/** Steps are stored one at a time (each one merges with the one before). */
let queue = Promise.resolve();

/**
 * @param {StepAdd} msg
 * @returns {Promise<{ index: number }>}
 */
async function storeStep(msg) {
  const ctx = session.stepContext(msg.sessionId, msg.event.atMs);
  if (!ctx) {
    setLastShot(null);
    return { index: -1 };
  }
  const { videoId } = ctx;
  const o = { hideEmails: ctx.hideEmails, words: ctx.words };
  const event = recheckStepEvent(msg.event, o);
  // Blurred at once and kept even when this event is dropped: the next event may reuse it.
  if (msg.screenshot && msg.shotRects && msg.shotViewport) {
    try {
      const image = await blurCapture(pngOf(msg.screenshot), { privateRects: msg.shotRects, viewport: msg.shotViewport });
      setLastShot({ sessionId: msg.sessionId, image, viewport: msg.shotViewport, atMs: Math.min(Math.max(0, Math.round(ctx.activeAt(msg.shotAt ?? event.atMs))), Math.round(ctx.activeMs)) });
    } catch {
      setLastShot(null);
    }
  } else if (!msg.reuseLast) {
    setLastShot(null);
  }
  const steps = await db.getSteps(videoId);
  // The page the session started on, or the page the last step was already on, is not a new
  // step (the page script reports every page it starts on).
  if (event.action === 'navigate') {
    const lastPage = /** @type {Record<string, any>|undefined} */ (steps.at(-1))?.['page'];
    if (steps.length === 0 || lastPage?.url === cleanUrl(event.page.url)) return { index: -1 };
  }
  if (steps.length >= MAX_STEPS) return { index: -1 };

  const target = event.target
    ? { ...event.target, selectors: rankSelectors(event.target.candidates, o) }
    : null;
  if (target) delete /** @type {Record<string, unknown>} */ (target)['candidates'];
  const times = stepTimes(
    { typed: event.action === 'type', atMs: event.atMs, doneAtMs: event.doneAtMs },
    { nowMs: Math.max(0, Math.round(ctx.activeMs)), prevMs: Number(/** @type {any} */ (steps.at(-1))?.timestampMs ?? 0), activeAt: ctx.activeAt },
  );
  /** @type {Record<string, any>} */
  const step = {
    id: newStepId(crypto.getRandomValues(new Uint8Array(8))),
    videoId,
    order: (steps.at(-1)?.order ?? 0) + 1,
    action: event.action,
    ...times,
    videoMs: null,
    page: pageInfo(event.page),
    frame: event.frame
      ? event.frame.map((hop) => ({ url: hop.url, selectors: hop.selectors.filter((c) => !candidateLeaks(/** @type {Record<string, unknown>} */ (c), o)) }))
      : null,
    target,
    value: event.redactedKind ? null : event.value,
    key: event.key,
    redacted: event.redactedKind !== null,
    redactedKind: event.redactedKind,
    after: null,
    instruction: '',
    edited: false,
    viewport: event.viewport,
    shotFile: null,
    noPicture: msg.noPicture,
    deleted: false,
  };
  step['instruction'] = writeInstruction(step, event.viewport).slice(0, 300);

  // Screenshot first (it belongs to this event even when the step merges into the one before).
  const shot = !msg.noPicture && (msg.screenshot || msg.reuseLast) && lastShot?.sessionId === msg.sessionId ? lastShot : null;
  /** @type {string|null} */
  let shotFile = null;
  if (shot) {
    const ring = event.action === 'navigate' || !event.target ? null : event.target.bbox;
    try {
      // Already blurred with the rectangles of its own capture (never with this event's alone).
      const webp = await makeStepImage(shot.image, { privateRects: [], ring, viewport: shot.viewport });
      shotFile = `${step['id']}.webp`;
      await opfs.writeFile(videoId, `steps/${shotFile}`, webp);
    } catch {
      shotFile = null;
    }
  }
  step['shotFile'] = shotFile;
  if (shotFile && shot) step['shotMs'] = shot.atMs;
  // Shown as "No picture" in the review page.
  step['noPicture'] = shotFile === null;

  const { steps: merged, merged: wasMerged } = mergeSteps(steps, step);
  /** @type {number} */
  let index;
  if (wasMerged) {
    // The last step changed (or the new one was dropped): store the new last step.
    const last = /** @type {Record<string, any>|undefined} */ (merged.at(-1));
    if (last) {
      if (shotFile && last['id'] !== step['id']) {
        // The picture of the step before. The merged step may name the new one already (typing twice).
        const old = /** @type {Record<string, any>|undefined} */ (steps.at(-1))?.['shotFile'];
        if (old && old !== shotFile) await opfs.deleteFile(videoId, `steps/${old}`).catch(() => undefined);
        last['shotFile'] = shotFile;
        last['shotMs'] = step['shotMs'];
        last['noPicture'] = false;
      } else if (shotFile && last['id'] !== step['id']) {
        await opfs.deleteFile(videoId, `steps/${shotFile}`).catch(() => undefined);
      }
      await db.putStep(/** @type {StepRecord} */ (/** @type {unknown} */ (last)));
    } else if (shotFile) {
      await opfs.deleteFile(videoId, `steps/${shotFile}`).catch(() => undefined);
    }
    index = -1;
  } else {
    await db.putStep(/** @type {StepRecord} */ (/** @type {unknown} */ (step)));
    index = merged.length;
  }
  await db.updateVideo(videoId, (r) => ({
    ...r,
    viewport: r.viewport ?? event.viewport,
    patternVersion: r.patternVersion + 1,
  }));
  session.setStepCount(msg.sessionId, (await db.getSteps(videoId)).length);
  return { index };
}
