// @ts-check
/**
 * Shuttle viewer: progressive enhancement for the server-rendered pages (screens.md 12).
 * The page works without this file. No innerHTML or any other HTML sink: text goes in with
 * textContent and createTextNode only (the page's CSP also turns on Trusted Types with no
 * policy, so a sink would throw). Talks only to its own server.
 *
 * Exports the password helpers and the crop maths for tests; the browser runs `init()` when loaded as a module.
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
// The printout's zoomed crop (screens.md 12.1). Paper sizes are CSS px (96 to the inch).

/** The room for pictures in a step on A4 with 12 mm margins (Letter has 22 px more). */
const PRINT_WIDTH = 636;
/** The tallest full picture with no crop beside it: `max-height: 95mm` in viewer.css. */
const PRINT_MAX_HEIGHT = 359;
/** Printed px per CSS px of the recorded page: 12 px text prints at 7.9 pt, 11 px at 7.2 pt. */
const ZOOM = 0.875;
/** Page kept around the element on each side (the ring takes 7), and the space between the pictures. */
const AROUND = 16;
const GAP = 8;

/** Window widths seen on common screens, tried when the recorded window's own width does not fit. */
const COMMON_WIDTHS = [1680, 1707, 1728, 1792, 1920, 2048, 2194, 2560, 2880, 3072, 3440, 3840];
/** Chrome's zoom levels: it keeps one for each site, so a later step can be on another. */
const ZOOM_LEVELS = [0.5, 0.67, 0.75, 0.8, 0.9, 1.1, 1.25, 1.5, 1.75, 2];

/**
 * The window widths (CSS px) the picture may show, the likely ones first. A picture is stored at CSS
 * size, at most 1600 px wide and smaller when the page was zoomed out, so its own width does not say
 * how wide the window was: `findPictureWidth` checks each against the ring in the picture.
 * @param {number} win the window width of step 1
 * @param {number} natural the picture's own width in px
 * @returns {number[]}
 */
export function widthCandidates(win, natural) {
  const all = [win, natural, ...ZOOM_LEVELS.flatMap((z) => [win / z, win * z]), ...COMMON_WIDTHS];
  return all.map(Math.round).filter((w, i, list) => w >= natural - 2 && list.indexOf(w) === i);
}

/**
 * How well the ring Shuttle draws around the element (pattern-format.md 3.4: a 3 CSS px line of
 * #2357c4, 4 px outside the box, with a 1 px white halo on both sides) is where the scale puts it.
 * Each side in the picture is looked at in 9 places: a thin line of the ring's hue with something
 * lighter right beside it and no more of that blue on either side, which a blue button or panel is not.
 * @param {{ data: Uint8ClampedArray, width: number, height: number }} px the picture
 * @param {{ x: number, y: number, width: number, height: number }} box the element, CSS px
 * @param {number} scale picture px per CSS px
 * @returns {number} the share of the places that match, or 0 when a side does not or fewer than two are in the picture
 */
export function ringMatch(px, box, scale) {
  /** @param {number} x @param {number} y @returns {number[]|null} */
  const at = (x, y) => {
    if (x < 0 || y < 0 || x >= px.width || y >= px.height) return null;
    const i = (y * px.width + x) * 4;
    return [px.data[i], px.data[i + 1], px.data[i + 2]];
  };
  const light = (/** @type {number[]} */ c) => 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2];
  /** #2357c4 or a blend of it with white, grey or black. @param {number[]} c */
  const ringBlue = ([r, g, b]) => b - r >= 45 && (g - r) / (b - r) > 0.05 && (g - r) / (b - r) < 0.62;
  const reach = Math.ceil(3 * scale) + 1;

  let sides = 0;
  let hits = 0;
  for (const [along, across, length, end, line, out] of /** @type {const} */ ([
    ['x', 'y', box.width, px.width, box.y - 4, -1],
    ['x', 'y', box.width, px.width, box.y + box.height + 4, 1],
    ['y', 'x', box.height, px.height, box.x - 4, -1],
    ['y', 'x', box.height, px.height, box.x + box.width + 4, 1],
  ])) {
    const middle = Math.floor(line * scale);
    const from = Math.max(0, box[along] * scale);
    const to = Math.min(end - 1, (box[along] + length) * scale);
    if (middle < 0 || middle >= px[across === 'x' ? 'width' : 'height'] || to - from < 4) continue;
    let found = 0;
    for (let i = 1; i <= 9; i++) {
      const p = Math.round(from + ((to - from) * i) / 10);
      const pixel = (/** @type {number} */ q) => (along === 'x' ? at(p, q) : at(q, p));
      /** @type {{ q: number, l: number }|null} */
      let best = null;
      for (const q of [middle, middle - 1, middle + 1]) {
        const c = pixel(q);
        if (c && ringBlue(c) && (!best || light(c) < best.l)) best = { q, l: light(c) };
      }
      if (!best) continue;
      const { q, l } = best;
      /** 2: lighter beside the line (the halo), 1: another colour, 0: more of the same blue. */
      const beside = (/** @type {number} */ dir) => {
        let seen = 0;
        for (let d = 1; d <= reach; d++) {
          const c = pixel(q + dir * d);
          if (!c || light(c) >= l + 30) return 2;
          if (!ringBlue(c)) seen = 1;
        }
        return seen;
      };
      // A thin halo can be lost on one side when a wide window was scaled down.
      const [a, b] = [beside(out), beside(-out)];
      if (a && b && a + b > 2) found++;
    }
    if (found < 7) return 0;
    sides++;
    hits += found;
  }
  return sides >= 2 ? hits / (sides * 9) : 0;
}

/**
 * The CSS width of the page in the picture: the one candidate whose ring is there. Null when none is,
 * or when two that would put the element in different places are.
 * @param {{ data: Uint8ClampedArray, width: number, height: number }} px
 * @param {{ x: number, y: number, width: number, height: number }} box
 * @param {number} win the window width of step 1
 * @returns {number|null}
 */
export function findPictureWidth(px, box, win) {
  const found = widthCandidates(win, px.width)
    .map((w) => ({ w, match: ringMatch(px, box, px.width / w) }))
    .filter((c) => c.match > 0)
    .sort((a, b) => b.match - a.match);
  if (found.length === 0) return null;
  const far = Math.max(Math.abs(box.x), Math.abs(box.y), box.x + box.width, box.y + box.height);
  const place = (/** @type {number} */ w) => (far * px.width) / w;
  return found.every((c) => Math.abs(place(c.w) - place(found[0].w)) <= 4) ? found[0].w : null;
}

/**
 * The crop for one step: which part of the page to show and how big to print it, beside the full
 * picture or, for a wide element, under it. Null when a crop would add nothing: the element is
 * outside the picture or covers half of it, or the full picture prints at a readable size anyway.
 * @param {{ x: number, y: number, width: number, height: number }} box the element, CSS px of the page
 * @param {{ width: number, height: number }} view the part of the page in the picture, CSS px
 * @returns {{ under: boolean, full: { width: number, height: number }, out: { width: number, height: number },
 *   region: { x: number, y: number, width: number, height: number } }|null}
 */
export function zoomPlan(box, view) {
  const x0 = Math.max(0, box.x);
  const y0 = Math.max(0, box.y);
  const w = Math.min(view.width, box.x + box.width) - x0;
  const h = Math.min(view.height, box.y + box.height) - y0;
  if (!(w > 0 && h > 0) || w * h >= (view.width * view.height) / 2) return null;
  if (Math.min(PRINT_WIDTH / view.width, PRINT_MAX_HEIGHT / view.height) >= ZOOM) return null;

  const needW = (w + 2 * AROUND) * ZOOM;
  const needH = (h + 2 * AROUND) * ZOOM;
  const ratio = view.width / view.height;
  // Beside: the full picture gives way (300 to 240 px) to a wider element before the crop goes under.
  const besideW = Math.min(300, 265 * ratio, Math.max(240, PRINT_WIDTH - GAP - needW));
  const under = needW > PRINT_WIDTH - GAP - besideW;
  const fullW = under ? Math.min(PRINT_WIDTH, 227 * ratio) : besideW;
  const full = { width: fullW, height: fullW / ratio };
  const outW = Math.min(under ? PRINT_WIDTH : PRINT_WIDTH - GAP - fullW, view.width * ZOOM);
  const outH = Math.min(under ? Math.min(210, Math.max(140, needH)) : Math.min(300, Math.max(150, full.height, needH)), view.height * ZOOM);
  const region = { width: outW / ZOOM, height: outH / ZOOM };
  /** Centred on the element, or from its start when it is longer than the crop; inside the picture. */
  const place = (/** @type {number} */ from, /** @type {number} */ size, /** @type {number} */ room, /** @type {number} */ all) =>
    Math.max(0, Math.min(all - room, size + 2 * AROUND > room ? from - AROUND : from + size / 2 - room / 2));
  return {
    under,
    full,
    out: { width: outW, height: outH },
    region: { x: place(x0, w, region.width, view.width), y: place(y0, h, region.height, view.height), ...region },
  };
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

/** @type {CanvasRenderingContext2D|null} */
let reader = null;

/**
 * The pixels of a loaded picture (from this server, so a canvas may be read), or null.
 * @param {HTMLImageElement} img
 */
function pixelsOf(img) {
  try {
    reader ??= document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    if (!reader) return null;
    reader.canvas.width = img.naturalWidth;
    reader.canvas.height = img.naturalHeight;
    reader.drawImage(img, 0, 0);
    return reader.getImageData(0, 0, img.naturalWidth, img.naturalHeight);
  } catch {
    return null;
  }
}

/**
 * Adds the zoomed crop to a step's picture: the same image again, moved and scaled inside a box
 * that hides the rest (viewer.css shows it in print only). Nothing until the picture is here, or
 * when the ring in it is not where the element should be.
 * @param {HTMLElement} link the picture's link
 * @param {number} win the window width of step 1
 */
function addZoom(link, win) {
  const img = /** @type {HTMLImageElement|null} */ ($('img', link));
  const [x, y, width, height] = (link.dataset.box || '').split(' ').map(Number);
  if (!img || !img.complete || !(img.naturalWidth > 0) || $('.v-zoom', link)) return;
  const px = pixelsOf(img);
  const cssWidth = px && findPictureWidth(px, { x, y, width, height }, win);
  if (!cssWidth) return;
  const view = { width: cssWidth, height: (img.naturalHeight * cssWidth) / img.naturalWidth };
  const plan = zoomPlan({ x, y, width, height }, view);
  if (!plan) return;
  const box = document.createElement('span');
  box.className = 'v-zoom';
  box.setAttribute('aria-hidden', 'true');
  const copy = document.createElement('img');
  copy.alt = '';
  copy.src = img.src;
  const { region, out } = plan;
  box.style.width = `${out.width}px`;
  box.style.aspectRatio = `${out.width} / ${out.height}`;
  copy.style.width = `${(view.width / region.width) * 100}%`;
  copy.style.height = `${(view.height / region.height) * 100}%`;
  copy.style.left = `${(-region.x / region.width) * 100}%`;
  copy.style.top = `${(-region.y / region.height) * 100}%`;
  box.append(copy);
  link.append(box);
  link.style.setProperty('--full-width', `${plan.full.width}px`);
  link.classList.add('has-zoom');
}

/** @param {HTMLElement} link */
function removeZoom(link) {
  $('.v-zoom', link)?.remove();
  link.classList.remove('has-zoom');
  link.style.removeProperty('--full-width');
}

/**
 * "Print or save as PDF". The printout needs every picture and the steps, so before it starts
 * (this button, or the browser's own Print) pictures that wait to be scrolled to load now and the
 * hidden steps tab shows, and each picture gets its zoomed crop; all of it is put back afterwards.
 */
function initPrint() {
  /** @type {(() => void)[]} */
  const restore = [];
  let prepared = false;
  /** @returns {HTMLImageElement[]} the pictures of the steps */
  const stepImages = () => /** @type {HTMLImageElement[]} */ ($$('.v-shot > img'));
  const win = Number($('[data-window]')?.dataset.window);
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
    for (const link of win > 0 ? $$('.v-shot[data-box]') : []) {
      const add = () => addZoom(link, win);
      const img = /** @type {HTMLImageElement|null} */ ($('img', link));
      add();
      if (img && !img.complete) img.addEventListener('load', add);
      restore.push(() => {
        img?.removeEventListener('load', add);
        removeZoom(link);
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
        await imagesLoaded(/** @type {HTMLImageElement[]} */ ($$('.v-zoom img')), 1000);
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
