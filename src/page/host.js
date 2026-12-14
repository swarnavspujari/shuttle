// @ts-check
/**
 * Page host (docs/contracts.md 1.1, 5.2, 5.3; docs/product/screens.md 2, 4, 5). A classic content
 * script with no imports or exports: the service worker injects it into the top frame of the
 * recorded tab with chrome.scripting.
 *
 * It adds exactly one element to the page (`<shuttle-ui>`, appended to `<html>`), with a closed
 * shadow root that holds the extension frames: the countdown, the control pill and the camera
 * bubble. It places them, keeps them inside the viewport and moves them when a frame asks. It
 * reads no recording state and listens to nothing the page can send: it only gets `page/*`
 * messages from the service worker, which also carries its frames' layout requests
 * (`page/frame-layout`, contracts.md 5.3). A frame that loads a second document (the page
 * navigated it) is replaced with a fresh one.
 */

(() => {
  const g = /** @type {Record<string, any>} */ (globalThis);
  if (g['shuttleHost'] || window.top !== window) return;

  const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  const SW_PATH = 'src/sw/service-worker.js';
  const FRAME_PATHS = {
    countdown: 'src/page/frames/countdown.html',
    pill: 'src/page/frames/pill.html',
    bubble: 'src/page/frames/bubble.html',
  };
  const FRAME_TITLES = {
    countdown: 'Shuttle countdown',
    pill: 'Shuttle controls',
    bubble: 'Shuttle camera',
  };
  /** Bubble diameters per size (screens.md 5). */
  const DIAMETER = { S: 120, M: 180, L: 260 };
  const EDGE = 16;
  const PILL_HEIGHT = 48;
  const MAX_LAYOUT = 4000;
  const SAVE_DELAY_MS = 400;
  const SHOT_MAX_MS = 2000;
  /** This document (a new page gets a new host): `page/ui-shot` replies with it. */
  const DOC = [...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, '0')).join('');

  /** @typedef {'countdown'|'pill'|'bubble'} FrameKind */
  /** @typedef {'S'|'M'|'L'} BubbleSize */
  /**
   * @typedef {Object} Placed
   * @property {FrameKind} kind
   * @property {HTMLIFrameElement} iframe
   * @property {number} x Left edge, viewport px.
   * @property {number} y Bottom edge, px above the bottom of the viewport.
   * @property {number} width
   * @property {number} height
   * @property {boolean} hidden
   */

  const CSS_TEXT = `
:host {
  all: initial !important;
  display: block !important;
  position: fixed !important;
  top: 0 !important;
  left: 0 !important;
  width: 0 !important;
  height: 0 !important;
  overflow: visible !important;
  z-index: 2147483647 !important;
  pointer-events: none !important;
  visibility: visible !important;
  opacity: 1 !important;
  transform: none !important;
  filter: none !important;
}
iframe {
  all: initial;
  position: fixed;
  display: block;
  box-sizing: border-box;
  margin: 0;
  padding: 0;
  border: 0;
  background: transparent;
  color-scheme: light dark;
  pointer-events: auto;
  visibility: visible;
}
iframe.countdown { top: 0; left: 0; width: 100vw; height: 100vh; z-index: 4; }
iframe.pending { visibility: hidden; }
iframe[hidden] { display: none; }
`;

  /** @type {HTMLElement|null} */
  let hostEl = null;
  /** @type {ShadowRoot|null} */
  let root = null;
  /** @type {string|null} */
  let sessionId = null;
  /** @type {Map<FrameKind, Placed>} */
  const placed = new Map();
  /** @type {{ x: number, y: number, size: BubbleSize }} */
  let bubbleSaved = { x: EDGE, y: EDGE + PILL_HEIGHT + 12, size: 'M' };
  /** @type {ReturnType<typeof setTimeout>|null} */
  let saveTimer = null;
  /** @type {ReturnType<typeof setTimeout>|null} */
  let shotTimer = null;
  /** @type {Promise<void>|null} Resolves once a frame with Shuttle's frames hidden is painted. */
  let shotPainted = null;
  /** @type {CSSStyleSheet|null} */
  let baseSheet = null;
  /** @type {CSSStyleSheet|null} */
  let shotSheet = null;

  /** @param {number} n @param {number} lo @param {number} hi */
  const clamp = (n, lo, hi) => Math.min(Math.max(n, lo), Math.max(lo, hi));

  /** @param {Placed} p */
  function apply(p) {
    if (p.kind === 'countdown') return;
    const vw = document.documentElement.clientWidth || window.innerWidth;
    const vh = window.innerHeight;
    p.x = clamp(p.x, 0, vw - p.width);
    p.y = clamp(p.y, 0, vh - p.height);
    const s = p.iframe.style;
    s.setProperty('left', `${Math.round(p.x)}px`);
    s.setProperty('bottom', `${Math.round(p.y)}px`);
    s.setProperty('width', `${Math.round(p.width)}px`);
    s.setProperty('height', `${Math.round(p.height)}px`);
    s.setProperty('z-index', p.kind === 'pill' ? '3' : '2');
  }

  /** @param {number} width @returns {BubbleSize} */
  function sizeFromWidth(width) {
    /** @type {BubbleSize[]} */
    const sizes = ['S', 'M', 'L'];
    let best = sizes[0] ?? 'M';
    for (const s of sizes) {
      if (Math.abs(DIAMETER[s] - width) < Math.abs(DIAMETER[best] - width)) best = s;
    }
    return best;
  }

  function saveBubbleSoon() {
    const p = placed.get('bubble');
    if (!p) return;
    bubbleSaved = { x: Math.round(p.x), y: Math.round(p.y), size: sizeFromWidth(p.width) };
    if (saveTimer !== null) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = null;
      void chrome.storage.local.set({ bubble: bubbleSaved }).catch(() => undefined);
    }, SAVE_DELAY_MS);
  }

  /** @returns {Promise<void>} */
  async function loadBubble() {
    try {
      const stored = /** @type {Record<string, any>} */ (await chrome.storage.local.get('bubble'));
      const b = stored['bubble'];
      const ok =
        b &&
        Number.isFinite(b.x) &&
        Number.isFinite(b.y) &&
        (b.size === 'S' || b.size === 'M' || b.size === 'L');
      if (ok) bubbleSaved = { x: b.x, y: b.y, size: b.size };
    } catch {
      // Keep the default place.
    }
  }

  function ensureHost() {
    if (hostEl && root) {
      if (!hostEl.isConnected) document.documentElement.append(hostEl);
      return /** @type {ShadowRoot} */ (root);
    }
    hostEl = document.createElement('shuttle-ui');
    root = hostEl.attachShadow({ mode: 'closed' });
    baseSheet = new CSSStyleSheet();
    baseSheet.replaceSync(CSS_TEXT);
    shotSheet = new CSSStyleSheet();
    // Not painted, still focusable (a focused pill keeps its focus during a picture).
    shotSheet.replaceSync('iframe { opacity: 0 !important; }');
    root.adoptedStyleSheets = [baseSheet];
    document.documentElement.append(hostEl);
    window.addEventListener('resize', onResize);
    return root;
  }

  /**
   * @param {FrameKind} frameKind
   * @returns {Placed}
   */
  function addFrame(frameKind) {
    const existing = placed.get(frameKind);
    if (existing) return existing;
    const shadow = ensureHost();
    const iframe = document.createElement('iframe');
    iframe.className = frameKind;
    iframe.title = FRAME_TITLES[frameKind];
    // The frame may load under the extension's dynamic id, so the camera is allowed by feature,
    // not by the src origin.
    if (frameKind === 'bubble') iframe.allow = 'camera *';
    if (frameKind !== 'countdown') iframe.classList.add('pending');
    // No session id in the URL: the frame asks the service worker for it (`sw/frame-hello`).
    iframe.src = chrome.runtime.getURL(FRAME_PATHS[frameKind]);
    /** @type {Placed} */
    const p = { kind: frameKind, iframe, x: EDGE, y: EDGE, width: 1, height: 1, hidden: false };
    if (frameKind === 'bubble') {
      const d = DIAMETER[bubbleSaved.size];
      Object.assign(p, { x: bubbleSaved.x, y: bubbleSaved.y, width: d, height: d });
    }
    placed.set(frameKind, p);
    // Countdown first, then the bubble, the pill last: the pill is the last focusable thing.
    const order = ['countdown', 'bubble', 'pill'];
    const after = [...shadow.children].find(
      (el) => order.indexOf(el.className.split(' ')[0] ?? '') > order.indexOf(frameKind),
    );
    shadow.insertBefore(iframe, after ?? null);
    let loads = 0;
    iframe.addEventListener('load', () => {
      loads += 1;
      if (loads === 1) {
        if (frameKind === 'countdown') iframe.focus();
        return;
      }
      // Our frame never navigates itself: a second document means the page navigated it (for
      // example `frames[0].location = ...`). Put a fresh frame in its place.
      replaceFrame(frameKind, iframe);
    });
    apply(p);
    return p;
  }

  /**
   * @param {FrameKind} frameKind
   * @param {HTMLIFrameElement} iframe The frame that loaded a second document.
   */
  function replaceFrame(frameKind, iframe) {
    const old = placed.get(frameKind);
    if (!old || old.iframe !== iframe) return;
    removeFrame(frameKind);
    const fresh = addFrame(frameKind);
    if (frameKind === 'pill') {
      fresh.x = old.x;
      fresh.y = old.y;
      apply(fresh);
    }
  }

  /** @param {FrameKind} frameKind */
  function removeFrame(frameKind) {
    const p = placed.get(frameKind);
    if (!p) return;
    placed.delete(frameKind);
    p.iframe.remove();
  }

  function unmountAll() {
    for (const k of [...placed.keys()]) removeFrame(k);
    window.removeEventListener('resize', onResize);
    hostEl?.remove();
    hostEl = null;
    root = null;
    sessionId = null;
    if (shotTimer !== null) clearTimeout(shotTimer);
    shotTimer = null;
    shotPainted = null;
  }

  /**
   * `page/ui-shot`: hides Shuttle's frames for a step picture, or shows them again. Hidden: resolves
   * once a frame without them is painted, and they come back on their own after SHOT_MAX_MS if the
   * service worker never says so.
   *
   * Tab videos: the frames are in the video too. Chrome has no way to leave an element of the page
   * out of a `tabCapture` stream (Region Capture `cropTo` and Element Capture `restrictTo` work only
   * on a tab capturing itself with getDisplayMedia), so the pill stays small instead (it shrinks
   * after 3 s) and is hidden only for the moment of a step picture.
   * @param {boolean} hidden
   * @returns {Promise<void>}
   */
  async function onShot(hidden) {
    if (shotTimer !== null) clearTimeout(shotTimer);
    shotTimer = null;
    if (!root || !baseSheet || !shotSheet) return;
    if (!hidden) {
      root.adoptedStyleSheets = [baseSheet];
      shotPainted = null;
      return;
    }
    // Already hidden (`preShot`): resolves when that hiding is painted, not two frames from now.
    if (!shotPainted) {
      root.adoptedStyleSheets = [baseSheet, shotSheet];
      shotPainted = nextFrame().then(nextFrame);
    }
    const painted = shotPainted;
    shotTimer = setTimeout(() => {
      shotTimer = null;
      shotPainted = null;
      if (root && baseSheet) root.adoptedStyleSheets = [baseSheet];
    }, SHOT_MAX_MS);
    await painted;
  }

  function onResize() {
    for (const p of placed.values()) apply(p);
  }

  /**
   * @param {unknown} v
   * @param {number} lo
   * @returns {v is number}
   */
  const inRange = (v, lo) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= MAX_LAYOUT;

  /**
   * A layout request from one of our frames, passed on by the service worker (contracts.md 5.3).
   * The frame kind was taken by the service worker from the sending frame's URL.
   * @param {FrameKind} frameKind
   * @param {'size'|'move'|'focus-page'} op
   * @param {number} x Width or dx.
   * @param {number} y Height or dy.
   */
  function onFrameLayout(frameKind, op, x, y) {
    const p = placed.get(frameKind);
    if (!p) return;
    if (op === 'size') {
      if (!inRange(x, 0) || !inRange(y, 0)) return;
      if (p.kind === 'countdown') {
        if (x === 0 && y === 0) removeFrame('countdown');
        return;
      }
      const empty = x === 0 || y === 0;
      p.hidden = empty;
      p.iframe.hidden = empty;
      if (empty) return;
      // Grow up and right from the bottom-left corner (tooltips, collapsing).
      p.width = x;
      p.height = y;
      p.iframe.classList.remove('pending');
      apply(p);
      if (p.kind === 'bubble') saveBubbleSoon();
      return;
    }
    if (op === 'move') {
      if (!inRange(x, -MAX_LAYOUT) || !inRange(y, -MAX_LAYOUT)) return;
      if (p.kind === 'countdown') return;
      p.x += x;
      p.y -= y;
      apply(p);
      if (p.kind === 'bubble') saveBubbleSoon();
      return;
    }
    if (x === 0 && y === 0) {
      p.iframe.blur();
      window.focus();
    }
  }

  /** @param {string} message */
  const bad = (message) => ({ ok: false, error: { code: 'E_BAD_MESSAGE', message } });

  /**
   * @param {Record<string, unknown>} msg
   * @param {string[]} keys
   */
  const exactKeys = (msg, keys) => {
    const own = Object.keys(msg).filter((k) => k !== 'v' && k !== 'target' && k !== 'type');
    return own.length === keys.length && keys.every((k) => Object.hasOwn(msg, k));
  };

  /** @param {unknown} v @returns {v is boolean} */
  const isBool = (v) => typeof v === 'boolean';

  /**
   * @param {Record<string, any>} msg
   * @returns {Promise<Record<string, unknown>>}
   */
  async function handle(msg) {
    if (msg.type === 'page/frame-layout') {
      const ok =
        exactKeys(msg, ['sessionId', 'frame', 'op', 'x', 'y']) &&
        Object.hasOwn(FRAME_PATHS, msg.frame) &&
        (msg.op === 'size' || msg.op === 'move' || msg.op === 'focus-page') &&
        inRange(msg.x, -MAX_LAYOUT) &&
        inRange(msg.y, -MAX_LAYOUT);
      if (!ok) return bad('This message is not valid.');
      if (msg.sessionId === sessionId) onFrameLayout(msg.frame, msg.op, msg.x, msg.y);
      return { ok: true };
    }
    if (msg.type === 'page/frame-hello') {
      const ok = exactKeys(msg, ['sessionId', 'frame']) && Object.hasOwn(FRAME_PATHS, msg.frame);
      if (!ok) return bad('This message is not valid.');
      return { ok: true, known: msg.sessionId === sessionId && placed.has(msg.frame) };
    }
    if (msg.type === 'page/ui-mount') {
      const ok =
        exactKeys(msg, ['sessionId', 'kind', 'countdown', 'pill', 'bubble']) &&
        (msg.kind === 'video' || msg.kind === 'steps') &&
        isBool(msg.countdown) &&
        isBool(msg.pill) &&
        isBool(msg.bubble);
      if (!ok) return bad('This message is not valid.');
      if (sessionId !== null && sessionId !== msg.sessionId) unmountAll();
      sessionId = msg.sessionId;
      if (msg.bubble && !placed.has('bubble')) await loadBubble();
      if (sessionId !== msg.sessionId) return { ok: true };
      ensureHost();
      if (msg.countdown) addFrame('countdown');
      else removeFrame('countdown');
      if (msg.bubble) addFrame('bubble');
      else removeFrame('bubble');
      if (msg.pill) addFrame('pill');
      else removeFrame('pill');
      return { ok: true };
    }
    if (msg.type === 'page/ui-update') {
      const ok =
        exactKeys(msg, ['sessionId', 'cameraHidden', 'collapsed']) &&
        isBool(msg.cameraHidden) &&
        (msg.collapsed === null || isBool(msg.collapsed));
      if (!ok) return bad('This message is not valid.');
      if (msg.sessionId !== sessionId) return { ok: true };
      const bubble = placed.get('bubble');
      if (bubble) bubble.iframe.hidden = msg.cameraHidden || bubble.hidden;
      return { ok: true };
    }
    if (msg.type === 'page/ui-shot') {
      if (!exactKeys(msg, ['sessionId', 'hidden']) || !isBool(msg.hidden)) return bad('This message is not valid.');
      if (msg.sessionId !== sessionId) return { ok: true, doc: null };
      await onShot(msg.hidden);
      // The service worker keeps a picture only when the same document answers before and after it.
      return { ok: true, doc: DOC };
    }
    if (!exactKeys(msg, ['sessionId'])) return bad('This message is not valid.');
    if (msg.sessionId === sessionId) unmountAll();
    return { ok: true };
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || typeof msg !== 'object' || msg.target !== 'page') return false;
    const types = ['page/ui-mount', 'page/ui-update', 'page/ui-unmount', 'page/frame-hello', 'page/frame-layout', 'page/ui-shot'];
    if (!types.includes(msg.type)) return false;
    const fromSw =
      sender.id === chrome.runtime.id &&
      !sender.tab &&
      sender.url === chrome.runtime.getURL(SW_PATH);
    if (!fromSw) {
      sendResponse({ ok: false, error: { code: 'E_FORBIDDEN_SENDER', message: 'Not allowed.' } });
      return false;
    }
    if (msg.v !== 1 || typeof msg.sessionId !== 'string' || !UUID_V4.test(msg.sessionId)) {
      sendResponse(bad('This message is not valid.'));
      return false;
    }
    handle(msg).then(sendResponse, () =>
      sendResponse({ ok: false, error: { code: 'E_INTERNAL', message: 'Something went wrong.' } }),
    );
    return true;
  });

  /** @returns {Promise<void>} */
  const nextFrame = () => new Promise((resolve) => requestAnimationFrame(() => resolve()));

  // Shared with steps.js (same isolated world, top frame). Nothing here reads or returns
  // recording data.
  g['shuttleHost'] = Object.freeze({
    /** @param {unknown} node */
    isOwnUi: (node) => hostEl !== null && node === hostEl,
    /**
     * Nothing to do here any more: the service worker hides the frames for exactly the moment of
     * the picture (`page/ui-shot`), in every kind of session. Waiting for animation frames here
     * held the step back until a link's new page had replaced this one, and the step was lost.
     */
    beforeShot: async () => undefined,
    afterShot: () => undefined,
    /**
     * A picture is about to be taken at once (`sw/step-preshot`): the frames are hidden now (the
     * service worker shows them again after it, as for `page/ui-shot`).
     * @returns {{ x: number, y: number, width: number, height: number }[]} Where they are, viewport px.
     */
    preShot: () => {
      if (!root || !baseSheet || !shotSheet) return [];
      void onShot(true);
      return [...placed.values()]
        .filter((p) => !p.iframe.hidden && p.kind !== 'countdown')
        .map((p) => p.iframe.getBoundingClientRect())
        .map((r) => ({ x: r.x - 4, y: r.y - 4, width: r.width + 8, height: r.height + 8 }))
        .slice(0, 4);
    },
  });
})();
