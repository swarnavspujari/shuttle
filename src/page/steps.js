// @ts-check
/**
 * Step capture loader (docs/contracts.md 1.1, 5.2 and 5.4). A classic content script with no
 * imports or exports: the service worker injects it into every frame of the recorded tab with
 * chrome.scripting, and it loads `steps-core.js` (web-accessible) on the first
 * `page/steps-start`. It handles `page/steps-start`, `page/steps-paused`, `page/steps-flush`,
 * `page/steps-stop` and (top frame only) `page/steps-rects` from the service worker only, and sends `sw/step-event`.
 */

(() => {
  const g = /** @type {Record<string, any>} */ (globalThis);
  if (g['shuttleStepsLoaded']) return;
  g['shuttleStepsLoaded'] = true;

  const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  const SW_PATH = 'src/sw/service-worker.js';

  /** @type {Promise<typeof import('./steps-core.js')>|null} */
  let core = null;
  /** The core once capture started. @type {typeof import('./steps-core.js')|null} */
  let started = null;
  const loadCore = () => {
    core ??= import(chrome.runtime.getURL('src/page/steps-core.js'));
    return core;
  };

  /** @param {string} message */
  const bad = (message) => ({ ok: false, error: { code: 'E_BAD_MESSAGE', message } });

  /**
   * Only the service worker may drive this script (sender kind `sw`, contracts.md 5.1).
   * @param {chrome.runtime.MessageSender} sender
   * @returns {boolean}
   */
  const fromServiceWorker = (sender) =>
    sender.id === chrome.runtime.id && !sender.tab && sender.url === chrome.runtime.getURL(SW_PATH);

  /**
   * @param {Record<string, unknown>} msg
   * @param {string[]} keys
   * @returns {boolean}
   */
  const exactKeys = (msg, keys) => {
    const own = Object.keys(msg).filter((k) => k !== 'v' && k !== 'target' && k !== 'type');
    return own.length === keys.length && keys.every((k) => Object.hasOwn(msg, k));
  };

  /** @param {unknown} words @returns {words is string[]} */
  const isWords = (words) =>
    Array.isArray(words) &&
    words.length <= 50 &&
    words.every((w) => typeof w === 'string' && w.length >= 1 && w.length <= 40);

  /** @param {unknown} t @returns {t is number} */
  const isTime = (t) => typeof t === 'number' && Number.isFinite(t) && t >= 0;

  /** @type {string|null} */
  let sessionId = null;

  /**
   * @param {import('../shared/types.js').StepEvent} event
   * @param {{ view: string, ownPage: boolean }} page
   * @returns {Promise<boolean>}
   */
  const send = async (event, page) => {
    if (sessionId === null) return false;
    const reply = await chrome.runtime.sendMessage({
      v: 1,
      target: 'sw',
      type: 'sw/step-event',
      sessionId,
      event,
      view: page.view,
      ownPage: page.ownPage,
    });
    return Boolean(reply && reply.ok === true && reply.accepted === true);
  };

  /** Shuttle's own page UI (host.js, same isolated world in the top frame), when present. */
  const host = () => /** @type {any} */ (g['shuttleHost']) ?? null;

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || typeof msg !== 'object' || msg.target !== 'page') return false;
    if (!['page/steps-start', 'page/steps-paused', 'page/steps-flush', 'page/steps-stop', 'page/steps-rects'].includes(msg.type)) return false;
    if (!fromServiceWorker(sender)) {
      sendResponse({ ok: false, error: { code: 'E_FORBIDDEN_SENDER', message: 'Not allowed.' } });
      return false;
    }
    if (msg.v !== 1 || typeof msg.sessionId !== 'string' || !UUID_V4.test(msg.sessionId)) {
      sendResponse(bad('This message is not valid.'));
      return false;
    }
    if (msg.type === 'page/steps-rects') {
      // Only the top frame answers: it works out the blur for the whole picture (its own fields,
      // same-origin frames, and every other-origin frame as a whole) right before the capture.
      if (window.top !== window || !exactKeys(msg, ['sessionId', 'settled']) || msg.sessionId !== sessionId) return false;
      loadCore().then(async (c) => (msg.settled === true ? c.settledTopRects() : c.topRects())).then(
        (r) => sendResponse({ ok: true, ...r }),
        () => sendResponse({ ok: false, error: { code: 'E_INTERNAL', message: 'Not loaded.' } }),
      );
      return true;
    }
    if (msg.type === 'page/steps-paused') {
      if (msg.sessionId !== sessionId || !exactKeys(msg, ['sessionId', 'from', 'to']) || !isTime(msg.from) || !isTime(msg.to)) return false;
      // After a start that is still loading the core.
      loadCore().then((c) => c.endPause({ from: msg.from, to: msg.to })).then(
        () => sendResponse({ ok: true }),
        () => sendResponse({ ok: false, error: { code: 'E_INTERNAL', message: 'Not loaded.' } }),
      );
      return true;
    }
    if (msg.type === 'page/steps-flush') {
      // Sent to every frame: only the one with unsent typing answers, once its step was handled.
      if (msg.sessionId !== sessionId || !exactKeys(msg, ['sessionId', 'stoppedAt']) || !isTime(msg.stoppedAt)) return false;
      const sent = started?.flushTyping(msg.stoppedAt);
      if (!sent) return false;
      void sent.then(() => sendResponse({ ok: true }));
      return true;
    }
    if (msg.type === 'page/steps-stop') {
      if (!exactKeys(msg, ['sessionId'])) {
        sendResponse(bad('This message is not valid.'));
        return false;
      }
      if (msg.sessionId === sessionId) {
        sessionId = null;
        void loadCore().then((c) => c.stopCapture());
      }
      sendResponse({ ok: true });
      return false;
    }
    const valid =
      exactKeys(msg, ['sessionId', 'hideEmails', 'words', 'pauses']) &&
      Array.isArray(msg.pauses) &&
      msg.pauses.every((/** @type {any} */ p) => isTime(p?.from) && isTime(p?.to)) &&
      typeof msg.hideEmails === 'boolean' &&
      isWords(msg.words);
    if (!valid) {
      sendResponse(bad('This message is not valid.'));
      return false;
    }
    sessionId = msg.sessionId;
    loadCore().then(
      (c) => {
        started = c;
        c.startCapture({
          sessionId: msg.sessionId,
          hideEmails: msg.hideEmails,
          words: msg.words,
          pauses: msg.pauses,
          send,
          isOwnUi: (node) => host()?.isOwnUi(node) === true,
          beforeShot: async () => {
            await host()?.beforeShot();
          },
          afterShot: () => host()?.afterShot(),
          preShot: (r) => {
            // Shuttle's frames are hidden now; their place is blurred too in case the picture is
            // taken before the page paints them hidden.
            const uiRects = host()?.preShot?.() ?? [];
            chrome.runtime
              .sendMessage({ v: 1, target: 'sw', type: 'sw/step-preshot', sessionId: msg.sessionId, ...r, uiRects })
              .catch(() => undefined);
          },
          left: (r) => {
            chrome.runtime.sendMessage({ v: 1, target: 'sw', type: 'sw/step-left', sessionId: msg.sessionId, ...r }).catch(() => undefined);
          },
        });
        sendResponse({ ok: true });
      },
      () => sendResponse({ ok: false, error: { code: 'E_INTERNAL', message: 'Not loaded.' } }),
    );
    return true;
  });
})();
