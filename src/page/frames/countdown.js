// @ts-check
/**
 * The countdown frame (docs/product/screens.md 2). Full-page overlay in tab mode; after "1" it
 * leaves the DOM, waits two frames, sends `off/countdown-done` and asks the host to remove it.
 */

import { MSG, TARGET } from '../../shared/protocol.js';
import { send } from '../../shared/messaging.js';
import { saveSettings } from '../../shared/settings.js';
import { getRecState } from '../../shared/state.js';
import { runCountdown } from '../components/countdown.js';
import { createLive, sessionFromSw, tellHost } from '../components/ui.js';

const SECONDS = 3;

/** @param {string} sessionId */
async function start(sessionId) {
  const rec = await getRecState();
  if (!rec || rec.sessionId !== sessionId) return;
  const live = createLive();
  /** @param {string} type */
  const finish = async (type) => {
    try {
      await send(TARGET.OFFSCREEN, type, { sessionId });
    } catch {
      live.assertive('Something went wrong. Try again.');
    }
    tellHost(sessionId, { kind: 'size', width: 0, height: 0 });
  };
  runCountdown(document.body, {
    seconds: SECONDS,
    live,
    onDone: () => void finish(MSG.COUNTDOWN_DONE),
    onCancel: () => void finish(MSG.COUNTDOWN_CANCEL),
    onRememberSkip: (skip) => void saveSettings({ countdown: !skip }).catch(() => live.assertive('Something went wrong. Try again.')),
  });
}

void sessionFromSw().then((sessionId) => {
  if (sessionId) void start(sessionId);
});
