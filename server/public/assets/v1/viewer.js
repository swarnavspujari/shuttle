// @ts-check
/**
 * Shuttle viewer: progressive enhancement for the server-rendered pages (screens.md 12).
 * The page works without this file. No innerHTML or any other HTML sink: text goes in with
 * textContent and createTextNode only (the page's CSP also turns on Trusted Types with no
 * policy, so a sink would throw). Talks only to its own server.
 *
 * Exports the password helpers for tests; the browser runs `init()` when loaded as a module.
 * The video player (controls, scrub bar, keys) is player.js.
 */
import { clock, failurePlan, initPlayer, isChromium, playbackPlan, reloadOutcome } from './player.js';

/** Password normalization, identical to the extension's (contracts 13.2). @param {string} p */
export function normalizePassword(p) {
  return p.normalize('NFC').replace(/[\s-]/g, '').toLowerCase();
}

/** @param {Uint8Array} bytes */
export function toBase64url(bytes) {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** @param {string} s */
export function fromBase64url(s) {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/**
 * The link key: PBKDF2-SHA256(normalizePassword(password), salt, iterations, 32 bytes), base64url.
 * Runs in the browser so the server never does the slow part and never sees the password.
 * @param {string} password
 * @param {string} saltB64 base64url of the 16-byte salt from the gate form
 * @param {number} iterations
 * @param {SubtleCrypto} [subtle]
 * @returns {Promise<string>}
 */
export async function deriveKey(password, saltB64, iterations, subtle = crypto.subtle) {
  const base = await subtle.importKey('raw', new TextEncoder().encode(normalizePassword(password)), 'PBKDF2', false, [
    'deriveBits',
  ]);
  const bits = await subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: fromBase64url(saltB64), iterations },
    base,
    256,
  );
  return toBase64url(new Uint8Array(bits));
}

/** "0:07", "1:02:03". @param {number} ms */
export function formatTime(ms) {
  return clock(ms / 1000);
}

// ---------------------------------------------------------------------------------------------
// Page helpers

/** @param {string} sel @param {ParentNode} [root] @returns {HTMLElement|null} */
const $ = (sel, root = document) => /** @type {HTMLElement|null} */ (root.querySelector(sel));
/** @param {string} sel @param {ParentNode} [root] @returns {HTMLElement[]} */
const $$ = (sel, root = document) => /** @type {HTMLElement[]} */ ([...root.querySelectorAll(sel)]);

/** @param {string} text @param {boolean} [assertive] */
function announce(text, assertive = false) {
  const region = $(`[data-live="${assertive ? 'assertive' : 'polite'}"]`);
  if (!region) return;
  region.textContent = '';
  setTimeout(() => {
    region.textContent = text;
  }, 50);
}

/** @param {string} name */
function iconEl(name) {
  const span = document.createElement('span');
  span.className = `n-icon n-i-${name}`;
  span.setAttribute('aria-hidden', 'true');
  return span;
}

/** @type {ReturnType<typeof setTimeout>|undefined} */
let toastTimer;
/** @param {string} text @param {boolean} [danger] */
function showToast(text, danger = false) {
  const region = $('[data-toasts]');
  if (!region) return;
  region.replaceChildren();
  const toast = document.createElement('div');
  toast.className = danger ? 'n-toast n-toast-danger' : 'n-toast';
  toast.setAttribute('role', 'status');
  toast.append(iconEl(danger ? 'warning' : 'check'));
  const label = document.createElement('span');
  label.textContent = text;
  toast.append(label);
  region.append(toast);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.remove(), 4000);
}

/** @param {EventTarget|null} t */
function isTyping(t) {
  if (!(t instanceof HTMLElement)) return false;
  return t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName);
}

function slugPath() {
  const m = /^\/v\/([A-Za-z0-9_-]{22})/.exec(location.pathname);
  return m ? `/v/${m[1]}` : '';
}

/**
 * Copies text from a promise. ClipboardItem keeps the click's permission while the text loads.
 * @param {Promise<string>} textPromise
 */
async function copyFrom(textPromise) {
  const CI = /** @type {any} */ (globalThis).ClipboardItem;
  if (CI && navigator.clipboard && navigator.clipboard.write) {
    try {
      const item = new CI({ 'text/plain': textPromise.then((t) => new Blob([t], { type: 'text/plain' })) });
      await navigator.clipboard.write([item]);
      return true;
    } catch {
      // fall through to writeText
    }
  }
  try {
    await navigator.clipboard.writeText(await textPromise);
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------------------------
// Password gate

function initGate() {
  const form = /** @type {HTMLFormElement|null} */ ($('form[data-gate]'));
  if (!form) return;
  form.hidden = false;
  const input = /** @type {HTMLInputElement} */ ($('#gate-password', form));
  const keyInput = /** @type {HTMLInputElement} */ ($('input[name="key"]', form));
  const button = /** @type {HTMLButtonElement} */ ($('[data-gate-submit]', form));
  const label = button.textContent || 'Watch video';
  const salt = form.dataset.salt || '';
  const iterations = Number(form.dataset.iterations) || 600000;
  input.value = '';
  input.focus();

  const wait = Number(form.dataset.retryAfter || 0);
  if (wait > 0) {
    input.disabled = true;
    button.disabled = true;
    setTimeout(() => {
      if (!salt) {
        // Answered before the server looked the video up: load the gate again for its salt.
        location.assign(slugPath() || '/');
        return;
      }
      input.disabled = false;
      button.disabled = false;
      input.focus();
    }, wait * 1000);
  }

  let busy = false;
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (busy || !salt || input.disabled || input.value === '') return;
    busy = true;
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
    button.replaceChildren(iconEl('lock'), document.createTextNode('Checking…'));
    announce('Checking the password');
    try {
      keyInput.value = await deriveKey(input.value, salt, iterations);
    } catch {
      busy = false;
      button.disabled = false;
      button.removeAttribute('aria-busy');
      button.replaceChildren(document.createTextNode(label));
      announce("This browser can't check the password. Try another browser.", true);
      return;
    }
    input.value = '';
    form.submit();
  });
}

// ---------------------------------------------------------------------------------------------
// Viewer page

function initTabs() {
  const tablist = $('[data-tabs]');
  const tabs = tablist ? $$('[role="tab"]', tablist) : [];
  if (!tablist || tabs.length < 2) return;
  tablist.hidden = false;
  /** @param {HTMLElement} tab @param {boolean} focus */
  const select = (tab, focus) => {
    for (const t of tabs) {
      const on = t === tab;
      t.setAttribute('aria-selected', String(on));
      t.tabIndex = on ? 0 : -1;
      const panel = document.getElementById(/** @type {string} */ (t.getAttribute('aria-controls')));
      if (panel) panel.hidden = !on;
    }
    if (focus) tab.focus();
  };
  for (const t of tabs) {
    const panel = document.getElementById(/** @type {string} */ (t.getAttribute('aria-controls')));
    if (panel) {
      panel.setAttribute('role', 'tabpanel');
      panel.setAttribute('aria-labelledby', t.id);
      panel.tabIndex = 0;
      const title = $('[data-panel-title]', panel);
      if (title) title.classList.add('n-vh');
    }
    t.addEventListener('click', () => select(t, false));
    t.addEventListener('keydown', (e) => {
      const i = tabs.indexOf(t);
      let next = -1;
      if (e.key === 'ArrowRight') next = (i + 1) % tabs.length;
      else if (e.key === 'ArrowLeft') next = (i - 1 + tabs.length) % tabs.length;
      else if (e.key === 'Home') next = 0;
      else if (e.key === 'End') next = tabs.length - 1;
      if (next >= 0) {
        e.preventDefault();
        select(tabs[next], true);
      }
    });
  }
  select(tabs[0], false);
}

/** @param {HTMLVideoElement|null} video */
function initTranscript(video) {
  const list = $('[data-lines]');
  if (!list) return;
  const lines = $$('.n-tline', list);
  const times = lines.map((l) => Number(l.dataset.ms) || 0);
  const scroller = list.closest('.v-panel') || list;
  let userScrolledAt = 0;
  for (const ev of ['wheel', 'touchmove']) {
    scroller.addEventListener(ev, () => (userScrolledAt = Date.now()), { passive: true });
  }

  for (const line of lines) {
    line.addEventListener('click', () => {
      if (!video) return;
      video.currentTime = (Number(line.dataset.ms) || 0) / 1000;
      markActive(video.currentTime * 1000, true);
    });
  }

  /** @type {HTMLElement|null} */
  let active = null;
  /** @param {number} ms @param {boolean} [force] */
  function markActive(ms, force = false) {
    let idx = -1;
    for (let i = 0; i < times.length && times[i] <= ms + 1; i++) idx = i;
    const next = idx >= 0 ? lines[idx] : null;
    if (next === active && !force) return;
    if (active) active.removeAttribute('aria-current');
    active = next;
    if (active) {
      active.setAttribute('aria-current', 'true');
      if (Date.now() - userScrolledAt > 5000 && !(document.activeElement instanceof HTMLInputElement)) {
        active.scrollIntoView({ block: 'nearest' });
      }
    }
  }
  if (video) {
    video.addEventListener('timeupdate', () => markActive(video.currentTime * 1000));
    video.addEventListener('play', () => list.setAttribute('data-playing', ''));
    video.addEventListener('pause', () => list.removeAttribute('data-playing'));
  }

  // Search
  const search = /** @type {HTMLInputElement|null} */ ($('[data-search]'));
  const nav = $('[data-search-nav]');
  const count = $('[data-search-count]');
  const prev = /** @type {HTMLButtonElement|null} */ ($('[data-prev]'));
  const next = /** @type {HTMLButtonElement|null} */ ($('[data-next]'));
  const texts = lines.map((l) => /** @type {HTMLElement} */ ($('.n-tline-text', l)));
  const originals = texts.map((t) => t.textContent || '');
  /** @type {HTMLElement[]} */
  let marks = [];
  let current = -1;

  function clearMarks() {
    texts.forEach((t, i) => {
      t.replaceChildren(document.createTextNode(originals[i]));
    });
    marks = [];
    current = -1;
  }

  /** @param {number} i */
  function goTo(i) {
    if (marks.length === 0) return;
    if (current >= 0) marks[current].classList.remove('v-mark-current');
    current = (i + marks.length) % marks.length;
    const m = marks[current];
    m.classList.add('v-mark-current');
    m.scrollIntoView({ block: 'nearest' });
    if (count) count.textContent = `${current + 1} of ${marks.length}`;
  }

  function runSearch() {
    if (!search) return;
    clearMarks();
    const q = search.value.trim();
    if (count) count.textContent = '';
    if (prev) prev.disabled = true;
    if (next) next.disabled = true;
    if (nav) nav.hidden = q === '';
    if (q === '') return;
    const ql = q.toLowerCase();
    texts.forEach((t, i) => {
      const text = originals[i];
      const lower = text.toLowerCase();
      let from = 0;
      let at = lower.indexOf(ql, from);
      if (at < 0) return;
      const parts = [];
      while (at >= 0) {
        if (at > from) parts.push(document.createTextNode(text.slice(from, at)));
        const mark = document.createElement('mark');
        mark.textContent = text.slice(at, at + q.length);
        parts.push(mark);
        marks.push(mark);
        from = at + q.length;
        at = lower.indexOf(ql, from);
      }
      if (from < text.length) parts.push(document.createTextNode(text.slice(from)));
      t.replaceChildren(...parts);
    });
    if (marks.length === 0) {
      if (count) count.textContent = `No matches for "${q}".`;
      return;
    }
    if (prev) prev.disabled = false;
    if (next) next.disabled = false;
    goTo(0);
  }

  if (search) {
    search.addEventListener('input', runSearch);
    search.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        goTo(e.shiftKey ? current - 1 : current + 1);
      } else if (e.key === 'Escape' && search.value) {
        search.value = '';
        runSearch();
      }
    });
  }
  if (prev) prev.addEventListener('click', () => goTo(current - 1));
  if (next) next.addEventListener('click', () => goTo(current + 1));

  const copy = $('[data-copy-transcript]');
  if (copy) {
    copy.addEventListener('click', async () => {
      const text = lines.map((l, i) => `[${formatTime(times[i])}] ${originals[i]}`).join('\n');
      const ok = await copyFrom(Promise.resolve(text));
      showToast(ok ? 'Transcript copied' : "Couldn't copy. Select the text and copy it instead.", !ok);
    });
  }
}

/** @param {HTMLVideoElement|null} video */
function initSteps(video) {
  const steps = $$('[data-steps] > li');
  const timed = steps.filter((s) => s.dataset.ms !== undefined);
  for (const b of $$('.v-step-time')) {
    b.addEventListener('click', () => {
      if (!video) return;
      video.currentTime = (Number(b.dataset.ms) || 0) / 1000;
      void video.play().catch(() => {});
    });
  }
  let stepsScrolledAt = 0;
  const stepsPanel = $('#panel-steps');
  if (stepsPanel) {
    for (const ev of ['wheel', 'touchmove']) {
      stepsPanel.addEventListener(ev, () => (stepsScrolledAt = Date.now()), { passive: true });
    }
  }
  if (video && timed.length) {
    /** @type {HTMLElement|null} */
    let current = null;
    video.addEventListener('timeupdate', () => {
      const ms = video.currentTime * 1000;
      /** @type {HTMLElement|null} */
      let found = null;
      for (const s of timed) if (Number(s.dataset.ms) <= ms) found = s;
      if (found === current) return;
      if (current) current.removeAttribute('aria-current');
      current = found;
      if (current) {
        current.setAttribute('aria-current', 'step');
        const panel = current.closest('.v-panel');
        if (panel && !(/** @type {HTMLElement} */ (panel)).hidden && Date.now() - stepsScrolledAt > 5000) {
          current.scrollIntoView({ block: 'nearest' });
        }
      }
    });
  }

  // Screenshot dialog
  const dialog = /** @type {HTMLDialogElement|null} */ ($('[data-shot-dialog]'));
  if (!dialog || typeof dialog.showModal !== 'function') return;
  const img = /** @type {HTMLImageElement} */ ($('[data-shot-img]', dialog));
  const title = /** @type {HTMLElement} */ ($('[data-shot-title]', dialog));
  /** @type {HTMLElement|null} */
  let opener = null;
  for (const a of $$('[data-shot]')) {
    a.addEventListener('click', (e) => {
      e.preventDefault();
      opener = a;
      const thumb = /** @type {HTMLImageElement|null} */ ($('img', a));
      img.src = /** @type {HTMLAnchorElement} */ (a).href;
      img.alt = thumb ? thumb.alt : '';
      title.textContent = `Step ${a.dataset.step} screenshot`;
      dialog.showModal();
    });
  }
  const close = $('[data-shot-close]', dialog);
  if (close) close.addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', (e) => {
    if (e.target === dialog) dialog.close();
  });
  dialog.addEventListener('close', () => {
    if (opener) opener.focus();
  });
}

/**
 * The chapter list under the player: a click seeks and plays (the link's own jump to the section
 * is for a page without JavaScript), and the chapter being played is marked.
 * @param {HTMLVideoElement|null} video
 */
function initChapters(video) {
  const links = $$('[data-chapter]');
  if (links.length === 0) return;
  const times = links.map((l) => Number(l.dataset.ms) || 0);
  for (const link of links) {
    link.addEventListener('click', (e) => {
      if (!video) return;
      e.preventDefault();
      video.currentTime = (Number(link.dataset.ms) || 0) / 1000;
      void video.play().catch(() => {});
    });
  }
  if (!video) return;
  /** @type {HTMLElement|null} */
  let current = null;
  video.addEventListener('timeupdate', () => {
    const ms = video.currentTime * 1000;
    let idx = -1;
    for (let i = 0; i < times.length && times[i] <= ms + 1; i++) idx = i;
    const next = idx >= 0 ? links[idx] : null;
    if (next === current) return;
    if (current) current.removeAttribute('aria-current');
    current = next;
    if (current) current.setAttribute('aria-current', 'time');
  });
}

/**
 * Resolves when every image has loaded or failed, or after `ms`.
 * @param {HTMLImageElement[]} imgs
 * @param {number} ms
 */
function imagesLoaded(imgs, ms) {
  const pending = imgs
    .filter((i) => !i.complete)
    .map(
      (i) =>
        new Promise((resolve) => {
          i.addEventListener('load', resolve, { once: true });
          i.addEventListener('error', resolve, { once: true });
        }),
    );
  if (pending.length === 0) return Promise.resolve();
  return Promise.race([Promise.all(pending), new Promise((resolve) => setTimeout(resolve, ms))]);
}

/**
 * "Print or save as PDF". The printout needs every picture and the steps, so before it starts
 * (this button, or the browser's own Print) pictures that wait to be scrolled to load now and the
 * hidden steps tab shows; both are put back afterwards.
 */
function initPrint() {
  /** @type {(() => void)[]} */
  const restore = [];
  let prepared = false;
  /** @returns {HTMLImageElement[]} the pictures of the steps */
  const stepImages = () => /** @type {HTMLImageElement[]} */ ($$('[data-steps] img'));
  const prepare = () => {
    if (prepared) return;
    prepared = true;
    for (const img of stepImages()) {
      if (img.loading !== 'lazy') continue;
      img.loading = 'eager';
      restore.push(() => {
        img.loading = 'lazy';
      });
    }
    for (const panel of $$('[data-panel="steps"][hidden]')) {
      panel.hidden = false;
      restore.push(() => {
        panel.hidden = true;
      });
    }
  };
  const undo = () => {
    for (const f of restore.splice(0)) f();
    prepared = false;
  };
  window.addEventListener('beforeprint', prepare);
  window.addEventListener('afterprint', undo);
  for (const b of $$('[data-print]')) {
    b.addEventListener('click', async () => {
      if (b.getAttribute('aria-busy') === 'true') return;
      prepare();
      // The browser prints what is loaded when its dialog opens: give the pictures a moment.
      b.setAttribute('aria-busy', 'true');
      /** @type {HTMLButtonElement} */ (b).disabled = true;
      try {
        await imagesLoaded(stepImages(), 5000);
      } finally {
        /** @type {HTMLButtonElement} */ (b).disabled = false;
        b.removeAttribute('aria-busy');
      }
      window.print();
    });
  }
}

function initCopyForAi() {
  const base = slugPath();
  for (const b of $$('[data-copy-ai]')) {
    b.addEventListener('click', async () => {
      const text = fetch(`${base}/ai.md`, { credentials: 'same-origin', cache: 'no-store' }).then((r) => {
        if (!r.ok) throw new Error('not available');
        return r.text();
      });
      const ok = await copyFrom(text);
      showToast(ok ? 'Copied for AI. Paste it into your AI.' : "Couldn't copy. Try again in a moment.", !ok);
    });
  }
}

/** The `/` key jumps to the transcript search. The player has its own keys (player.js). */
function initKeys() {
  document.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || isTyping(e.target) || e.key !== '/') return;
    const search = /** @type {HTMLInputElement|null} */ ($('[data-search]'));
    if (search && search.offsetParent !== null) {
      e.preventDefault();
      search.focus();
    }
  });
}

function countView() {
  const base = slugPath();
  if (base) void fetch(`${base}/view`, { method: 'POST', credentials: 'same-origin', cache: 'no-store' }).catch(() => {});
}

/** Milliseconds before the page asks again while the finished file is on its way. */
const RETRY_MS = 15000;

const chromiumHere = () => isChromium(navigator.userAgent, /** @type {any} */ (navigator).userAgentData?.brands);

/** The sessionStorage key that counts this tab's reloads of this video ('' without a video id). */
function reloadKey() {
  const m = /^\/v\/([A-Za-z0-9_-]{22})/.exec(location.pathname);
  return m ? `shuttle-reloads:${m[1]}` : '';
}

/** @returns {number} How many "almost ready" reloads this tab did for this video. */
function reloadsDone() {
  try {
    const key = reloadKey();
    return key ? Number(sessionStorage.getItem(key)) || 0 : 0;
  } catch {
    return 0;
  }
}

/** Reloads the page after `ms`, counting the reload. */
function reloadLater(ms) {
  setTimeout(() => {
    try {
      const key = reloadKey();
      if (key) sessionStorage.setItem(key, String(reloadsDone() + 1));
    } catch {
      // no storage: the page keeps reloading, as before
    }
    location.reload();
  }, ms);
}

/**
 * A player that cannot play shows a card instead of a dead picture: "almost ready" (and a reload
 * every 15 seconds, at most RELOAD_LIMIT times) while the streamed copy is all there is, a plain
 * message once the file is the finished one. After the last reload a Chromium browser tries the
 * streamed copy anyway; any other browser gets the plain message. The server renders both cards
 * hidden next to the player.
 * @param {HTMLElement} box the player
 * @param {HTMLVideoElement} video
 */
function initFallback(box, video) {
  const final = box.dataset.mediaFinal !== '0';
  let shown = false;
  let gaveUp = false;
  /** @param {'processing'|'error'} kind */
  const show = (kind) => {
    const card = $(`[data-fallback="${kind}"]`);
    if (shown || !card) return;
    shown = true;
    video.pause();
    video.removeAttribute('src');
    video.load();
    box.hidden = true;
    card.hidden = false;
    if (kind === 'processing') reloadLater(RETRY_MS);
  };
  /**
   * The player cannot play. After the reload limit a Chromium browser keeps the player (`gaveUp`)
   * and tries the streamed copy anyway; the next error then shows the plain message.
   * @param {'processing'|'error'} kind
   */
  const fail = (kind) => {
    if (kind === 'processing') {
      const next = gaveUp ? 'error' : reloadOutcome({ reloads: reloadsDone(), chromium: chromiumHere() });
      if (next === 'try') {
        gaveUp = true;
        return;
      }
      kind = next === 'reload' ? 'processing' : 'error';
    }
    show(kind);
  };
  const plan = playbackPlan({
    final,
    mediaType: box.dataset.mediaType || null,
    canPlayType: (t) => video.canPlayType(t),
    chromium: chromiumHere(),
  });
  if (plan === 'processing') {
    fail('processing');
    if (!gaveUp) return;
  }
  video.addEventListener('error', () => fail(failurePlan(final)));
  // The error can come before this script runs (the page's own load of the file).
  if (video.error && video.error.code !== 1) fail(failurePlan(final));
}

function initViewer() {
  const video = /** @type {HTMLVideoElement|null} */ ($('video[data-video]'));
  const box = $('[data-player]');
  if (box && video) initFallback(box, video);
  if (box && !initPlayer(box, { announce })) {
    // Not all of the player's markup is there: leave the browser's own controls on.
    for (const el of $$('[data-bar], [data-big]', box)) el.hidden = true;
  }
  initTabs();
  initTranscript(video);
  initSteps(video);
  initChapters(video);
  initPrint();
  initCopyForAi();
  initKeys();
  if (video) video.addEventListener('play', countView, { once: true });
  else countView();
}

export function init() {
  for (const el of $$('[data-js], .v-js-only')) el.hidden = false;
  for (const el of $$('[data-nojs], .v-no-js')) el.hidden = true;
  const page = document.body.dataset.page;
  if (page === 'gate') initGate();
  else if (page === 'viewer') initViewer();
  else if (page === 'almost-ready') {
    if (reloadOutcome({ reloads: reloadsDone(), chromium: false }) === 'reload') {
      reloadLater(Number(document.body.dataset.refreshMs) || 15000);
    } else {
      // Gave up: say "try again", not "this page will refresh by itself".
      for (const el of $$('.v-js-only')) el.hidden = true;
      for (const el of $$('.v-no-js')) el.hidden = false;
    }
  }
}

if (typeof document !== 'undefined' && typeof window !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
}
