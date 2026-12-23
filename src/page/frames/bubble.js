// @ts-check
/**
 * The camera bubble frame (docs/product/screens.md 5). Shows the camera mirrored in a circle.
 * The page host moves the frame (asked with `move`) and remembers where it is; the frame picks
 * its size and hides itself (size 0) while the camera is hidden or not available.
 */

import { MSG, TARGET } from '../../shared/protocol.js';
import { send } from '../../shared/messaging.js';
import { loadSettings } from '../../shared/settings.js';
import { getRecState, onRecState } from '../../shared/state.js';
import { BUBBLE_PAD, BUBBLE_SIZES, mountBubble } from '../components/bubble.js';
import { createLive, sessionFromSw, tellHost } from '../components/ui.js';

const UNAVAILABLE_MS = 3000;

/** @returns {Promise<'S'|'M'|'L'>} */
async function savedSize() {
  try {
    const stored = /** @type {Record<string, any>} */ (await chrome.storage.local.get('bubble'));
    const size = stored['bubble']?.size;
    return size === 'S' || size === 'L' ? size : 'M';
  } catch {
    return 'M';
  }
}

/** @param {string} sessionId */
async function start(sessionId) {
  const rec = await getRecState();
  if (!rec || rec.sessionId !== sessionId) return;
  const [settings, size] = await Promise.all([loadSettings(), savedSize()]);
  const live = createLive();
  let hidden = rec.cameraHidden;
  let unavailable = false;

  const report = () => {
    if (hidden || unavailable) {
      tellHost(sessionId, { kind: 'size', width: 0, height: 0 });
      return;
    }
    const d = BUBBLE_SIZES[bubble.getSize()] + 2 * BUBBLE_PAD;
    tellHost(sessionId, { kind: 'size', width: d, height: d });
  };

  /** @param {'camera-hide'|'camera-show'} command */
  const command = (command) =>
    send(TARGET.OFFSCREEN, MSG.COMMAND, { sessionId, command, reason: null }).catch(() =>
      live.assertive('Something went wrong. Try again.'),
    );

  const bubble = mountBubble(document.body, {
    size,
    live,
    onResize: report,
    onMove: (dx, dy) => tellHost(sessionId, { kind: 'move', dx, dy }),
    onHide: () => {
      hidden = true;
      report();
      void command('camera-hide');
    },
  });
  report();

  const lost = () => {
    if (unavailable) return;
    bubble.showUnavailable();
    live.polite('Camera not available.');
    setTimeout(() => {
      unavailable = true;
      report();
    }, UNAVAILABLE_MS);
  };

  // Listening before the camera opens: getUserMedia can wait for a permission prompt or a slow
  // device for seconds, and a hide or show in that time (the pill, the keyboard) must not be lost.
  onRecState((next) => {
    if (!next || next.sessionId !== sessionId) return;
    if (next.cameraHidden !== hidden) {
      hidden = next.cameraHidden;
      report();
    }
  });

  try {
    const deviceId = settings.cameraDeviceId;
    const stream = await navigator.mediaDevices.getUserMedia({
      video: deviceId ? { deviceId: { exact: deviceId } } : true,
      audio: false,
    });
    for (const track of stream.getVideoTracks()) track.addEventListener('ended', lost);
    bubble.setStream(stream);
  } catch {
    lost();
  }
}

void sessionFromSw().then((sessionId) => {
  if (sessionId) void start(sessionId);
});
