// @ts-check
/**
 * The control pill frame (docs/product/screens.md 4). Loaded by the page host as `pill.html`; it
 * asks the service worker for its session (`sw/frame-hello`) and stays inert without one. Reads
 * the recording state from `chrome.storage.session` and sends `off/command`. Stop, Finish, Start
 * over and Delete act only on a press the person could see (`visibilityGuard`).
 */

import { MSG, TARGET } from '../../shared/protocol.js';
import { send } from '../../shared/messaging.js';
import { loadSettings } from '../../shared/settings.js';
import { getRecState, onRecState } from '../../shared/state.js';
import { getStepText } from '../../store/db.js';
import { mountPill } from '../components/pill.js';
import { createLive, sessionFromSw, tellHost, visibilityGuard } from '../components/ui.js';

/** @param {string} sessionId */
async function start(sessionId) {
  const rec = await getRecState();
  if (!rec || rec.sessionId !== sessionId) return;
  const settings = await loadSettings();
  const live = createLive();
  const pill = mountPill(document.body, {
    kind: rec.kind,
    variant: 'page',
    shrink: settings.shrinkControls,
    live,
    guard: visibilityGuard(),
    send: async (command, reason) => {
      await send(TARGET.OFFSCREEN, MSG.COMMAND, { sessionId, command, reason });
    },
    onMove: (dx, dy) => tellHost(sessionId, { kind: 'move', dx, dy }),
    stepText: (n) => getStepText(rec.videoId, n).catch(() => null),
    onLayout: () => reportSize(),
  });
  const reportSize = () => {
    const r = pill.element.getBoundingClientRect();
    tellHost(sessionId, { kind: 'size', width: Math.ceil(r.width), height: Math.ceil(r.height) });
  };
  new ResizeObserver(reportSize).observe(pill.element);
  pill.update(rec);
  reportSize();
  onRecState((next) => {
    if (next && next.sessionId === sessionId) pill.update(next);
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes['settings']) return;
    const value = /** @type {{ shrinkControls?: unknown }|undefined} */ (changes['settings'].newValue);
    if (typeof value?.shrinkControls === 'boolean') pill.setShrink(value.shrinkControls);
  });
}

void sessionFromSw().then((sessionId) => {
  if (sessionId) void start(sessionId);
});
