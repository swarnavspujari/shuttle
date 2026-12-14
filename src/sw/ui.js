// @ts-check
/**
 * Page UI and badge (sections 3.3 and 3.6). The service worker keeps no state in variables: what
 * it needs to know about the session before a change it reads from `chrome.storage.session`.
 */

import { BADGE_COLORS, PATHS } from '../shared/constants.js';
import { MSG, TARGET, frameKindOf } from '../shared/protocol.js';
import { send } from '../shared/messaging.js';
import { isRestrictedUrl } from '../shared/lib.js';
import { getRecState } from '../shared/state.js';

/** @typedef {import('../shared/types.js').RecState} RecState */

/** @param {RecState} rec @returns {boolean} True when the session lives in one tab. */
export function isTabSession(rec) {
  return rec.kind === 'steps' || rec.source === 'tab';
}

/**
 * Badge text, color and title for a state (3.3).
 * @param {RecState|null} rec
 * @returns {Promise<void>}
 */
export async function setBadge(rec) {
  const active = rec && (rec.state === 'recording' || rec.state === 'paused' || rec.state === 'stopping');
  if (!rec || !active) {
    await chrome.action.setBadgeText({ text: '' });
    await chrome.action.setTitle({ title: 'Shuttle' });
    return;
  }
  /** @type {string} */
  let text;
  // Never empty while capturing (a steps session with no steps yet shows "0"): the badge is the
  // one sign of capture that the recorded page cannot hide or cover.
  if (rec.kind === 'steps') text = String(rec.stepCount);
  else text = rec.captureSteps ? String(rec.stepCount) : 'REC';
  const paused = rec.state === 'paused';
  const color = paused ? BADGE_COLORS.muted : rec.kind === 'steps' ? BADGE_COLORS.accentText : BADGE_COLORS.recStrong;
  const title = paused ? 'Shuttle: paused' : rec.kind === 'steps' ? 'Shuttle: capturing steps' : 'Shuttle: recording';
  await chrome.action.setBadgeText({ text });
  await chrome.action.setBadgeBackgroundColor({ color });
  await chrome.action.setTitle({ title });
}

/** Shows "!" for 4 s after a failed start. @returns {Promise<void>} */
export async function flashStartFailed() {
  await chrome.action.setBadgeText({ text: '!' });
  await chrome.action.setBadgeBackgroundColor({ color: BADGE_COLORS.danger });
  setTimeout(() => {
    void chrome.storage.session.get('rec').then((stored) => {
      if (!stored['rec']) void chrome.action.setBadgeText({ text: '' });
    });
  }, 4000);
}

/**
 * Injects the page host and mounts the pill (and bubble, countdown). Fails quietly where Shuttle
 * has no access to the page (3.6 rule 3).
 * @param {RecState} rec
 * @param {boolean} countdown
 * @returns {Promise<boolean>} True when the page took it.
 */
export async function mountUi(rec, countdown) {
  if (rec.tabId === null) return false;
  try {
    const tab = await chrome.tabs.get(rec.tabId);
    if (tab.url && isRestrictedUrl(tab.url)) return false;
    await chrome.scripting.executeScript({ target: { tabId: rec.tabId, frameIds: [0] }, files: [PATHS.hostScript] });
    await send(
      TARGET.PAGE,
      MSG.UI_MOUNT,
      { sessionId: rec.sessionId, kind: rec.kind, countdown, pill: true, bubble: rec.kind === 'video' && rec.cameraOn },
      { tabId: rec.tabId, frameId: 0 },
    );
    return true;
  } catch {
    return false;
  }
}

/** @param {RecState} rec @returns {Promise<void>} */
export async function updateUi(rec) {
  if (rec.tabId === null) return;
  await send(
    TARGET.PAGE,
    MSG.UI_UPDATE,
    { sessionId: rec.sessionId, cameraHidden: rec.cameraHidden, collapsed: null },
    { tabId: rec.tabId, frameId: 0 },
  ).catch(() => undefined);
}

/** @param {RecState} rec @returns {Promise<void>} */
export async function unmountUi(rec) {
  if (rec.tabId === null) return;
  await send(TARGET.PAGE, MSG.UI_UNMOUNT, { sessionId: rec.sessionId }, { tabId: rec.tabId, frameId: 0 }).catch(
    () => undefined,
  );
}

/**
 * The live tab session when `sender` is one of Shuttle's frames inside its recorded tab (a child
 * frame, never the top frame), else null (contracts.md 5.3). `routeCheck` has already made sure
 * the sender is an extension frame page.
 * @param {chrome.runtime.MessageSender} sender
 * @returns {Promise<{ rec: RecState, tabId: number, frame: 'countdown'|'pill'|'bubble' }|null>}
 */
async function frameSession(sender) {
  const frame = frameKindOf(sender.url);
  const rec = await getRecState();
  if (!frame || !rec || rec.tabId === null || !isTabSession(rec) || rec.state === 'stopped') return null;
  if (sender.tab?.id !== rec.tabId || typeof sender.frameId !== 'number' || sender.frameId <= 0) return null;
  return { rec, tabId: rec.tabId, frame };
}

/**
 * `sw/frame-hello`: a frame asks which session it serves. The answer is the live session id only
 * for a frame in the recorded tab whose page host has mounted a frame of that kind; any other
 * frame gets null and stays inert.
 * @param {chrome.runtime.MessageSender} sender
 * @returns {Promise<{ sessionId: string|null }>}
 */
export async function frameHello(sender) {
  const s = await frameSession(sender);
  if (!s) return { sessionId: null };
  try {
    const reply = await send(
      TARGET.PAGE,
      MSG.UI_FRAME_HELLO,
      { sessionId: s.rec.sessionId, frame: s.frame },
      { tabId: s.tabId, frameId: 0 },
    );
    return { sessionId: reply['known'] === true ? s.rec.sessionId : null };
  } catch {
    return { sessionId: null };
  }
}

/** Layout requests are passed on one at a time, in the order they arrive. */
let layoutChain = Promise.resolve();

/**
 * `sw/frame-layout`: passes a frame's size or move request to the page host of its tab, as
 * `page/frame-layout`. The frame kind comes from the sender's URL, never from a field.
 * @param {{ sessionId: string, op: 'size'|'move'|'focus-page', x: number, y: number }} msg Checked by routeCheck.
 * @param {chrome.runtime.MessageSender} sender
 * @returns {Promise<Record<string, never>>}
 */
export async function frameLayout(msg, sender) {
  const next = layoutChain.then(async () => {
    const s = await frameSession(sender);
    if (!s || s.rec.sessionId !== msg.sessionId) return;
    await send(
      TARGET.PAGE,
      MSG.UI_FRAME_LAYOUT,
      { sessionId: msg.sessionId, frame: s.frame, op: msg.op, x: msg.x, y: msg.y },
      { tabId: s.tabId, frameId: 0 },
    );
  });
  layoutChain = next.catch(() => undefined);
  await layoutChain;
  return {};
}

/**
 * Opens the review page in a new active tab next to the recorded tab (3.1, `stopped`).
 * @param {RecState} rec
 * @returns {Promise<void>}
 */
export async function openReview(rec) {
  const url = chrome.runtime.getURL(`${PATHS.review}?id=${encodeURIComponent(rec.videoId)}&from=stop`);
  /** @type {chrome.tabs.CreateProperties} */
  const props = { url, active: true };
  if (rec.tabId !== null) {
    try {
      const tab = await chrome.tabs.get(rec.tabId);
      props.index = tab.index + 1;
      props.windowId = tab.windowId;
    } catch {
      // The tab was closed: open it in the current window.
    }
  }
  if (props.windowId === undefined) {
    const windows = await chrome.windows.getAll({ windowTypes: ['normal'] });
    const target = windows.find((w) => w.focused) ?? windows[0];
    if (target?.id !== undefined) props.windowId = target.id;
  }
  const tab = await chrome.tabs.create(props);
  if (tab.windowId !== undefined) await chrome.windows.update(tab.windowId, { focused: true }).catch(() => undefined);
}
