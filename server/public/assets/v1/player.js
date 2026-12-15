// @ts-check
/**
 * The viewer's video player (screens.md 12.1). The page ships the browser's own controls so it
 * plays without JavaScript; `initPlayer` turns them off and wires the Shuttle controls the server
 * rendered next to the video: play and pause, a scrub bar with the buffered range, the time, the
 * speed menu, captions, volume and full screen, and the keys (Space or K, arrows, F, M, C, < and >).
 *
 * No HTML sinks: text goes in with textContent only (the page's CSP turns on Trusted Types), and
 * widths and positions are set through the style object, which the CSP allows. No network.
 *
 * The pure helpers are exported for the unit tests.
 */

/** The speeds in the menu. Keep in step with SPEEDS in src/viewer/player.js. */
export const SPEEDS = [0.5, 1, 1.25, 1.5, 2];
/** Seconds the arrow keys and J / L move. */
export const SEEK_SECONDS = 5;
/** Seconds the player waits, playing and untouched, before the controls fade out. */
const IDLE_MS = 2500;

/** "0:07", "2:57", "1:02:03" from seconds; 0:00 when the value is not a time. @param {number} seconds */
export function clock(seconds) {
  const total = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

/**
 * A codec string per container for `canPlayType`. The server stores only the container
 * ("video/webm"), and the streamed live copy is H.264, so that is the codec to ask about.
 */
const H264_PROBES = {
  'video/webm': 'video/webm; codecs="avc1.640028"',
  'video/mp4': 'video/mp4; codecs="avc1.640028"',
};

/**
 * Whether the browser is Chromium-based (Chrome, Edge, Brave, Opera, Samsung Internet). Every
 * browser on an iPhone or iPad is WebKit underneath, whatever its name says.
 * @param {string} userAgent
 * @param {{ brand: string }[]} [brands] navigator.userAgentData.brands, when there is one
 */
export function isChromium(userAgent, brands) {
  if (/iPhone|iPad|iPod/.test(userAgent)) return false;
  if (Array.isArray(brands) && brands.some((b) => b && b.brand === 'Chromium')) return true;
  return /\b(?:Chrome|Chromium)\/\d/.test(userAgent);
}

/**
 * Whether to start the player or show "almost ready". While the served file is not the finished
 * one it is the streamed H.264 copy, which a browser must be able to play: Safari and iPhone
 * cannot play H.264 in WebM, and only Chromium plays it (even there seeking can fail,
 * which `failurePlan` covers). A finished file always gets the player.
 * @param {{ final: boolean, mediaType: string|null, canPlayType: (type: string) => string, chromium: boolean }} o
 * @returns {'play'|'processing'}
 */
export function playbackPlan({ final, mediaType, canPlayType, chromium }) {
  if (final || !mediaType) return 'play';
  // Chromium plays H.264 in WebM (MediaRecorder writes it) but its canPlayType says '' for it, so
  // for WebM only the browser decides; elsewhere the copy is unplayable.
  if (mediaType === 'video/webm') return chromium ? 'play' : 'processing';
  const probe = /** @type {Record<string, string>} */ (H264_PROBES)[mediaType];
  if (!probe) return 'play';
  return canPlayType(probe) === '' ? 'processing' : 'play';
}

/**
 * What to show when the `<video>` reports an error: "almost ready" while a finished file is still
 * coming (the page reloads and tries again), a plain message when this is the finished file.
 * @param {boolean} final
 * @returns {'processing'|'error'}
 */
export function failurePlan(final) {
  return final ? 'error' : 'processing';
}

/** How many times "almost ready" reloads the page (every 15 s, so about 10 minutes) before it gives up. */
export const RELOAD_LIMIT = 40;

/**
 * What "almost ready" does next. It reloads until `limit` reloads are used up; then a Chromium
 * browser tries the streamed copy anyway (`try`), and any other browser gets the error card.
 * @param {{ reloads: number, chromium: boolean, limit?: number }} o reloads: how many were done
 * @returns {'reload'|'try'|'error'}
 */
export function reloadOutcome({ reloads, chromium, limit = RELOAD_LIMIT }) {
  if (reloads < limit) return 'reload';
  return chromium ? 'try' : 'error';
}

/**
 * What a screen reader says for the seek slider: "0:07 of 0:16".
 * @param {number} current seconds
 * @param {number} duration seconds, or 0 when not known yet
 */
export function valueText(current, duration) {
  return duration > 0 ? `${clock(current)} of ${clock(duration)}` : clock(current);
}

/**
 * The next speed in the menu, one step up (1) or down (-1); stops at the ends. A speed that is not
 * a step (the browser can hold any rate) moves to the nearest step in that direction.
 * @param {number} current @param {1|-1} dir
 */
export function nextSpeed(current, dir) {
  if (dir > 0) return SPEEDS.find((s) => s > current + 1e-9) ?? SPEEDS[SPEEDS.length - 1];
  return [...SPEEDS].reverse().find((s) => s < current - 1e-9) ?? SPEEDS[0];
}

/**
 * A position moved by `delta` seconds, kept inside the video.
 * @param {number} current @param {number} delta @param {number} duration NaN or 0 when unknown
 */
export function seekTo(current, delta, duration) {
  const t = Math.max(0, current + delta);
  return Number.isFinite(duration) && duration > 0 ? Math.min(t, duration) : t;
}

/**
 * Where the buffered range that holds `t` ends (0 when nothing is buffered there).
 * @param {{ length: number, start: (i: number) => number, end: (i: number) => number }} ranges a TimeRanges
 * @param {number} t seconds
 */
export function bufferedEnd(ranges, t) {
  for (let i = 0; i < ranges.length; i++) {
    if (ranges.start(i) <= t + 0.25 && t <= ranges.end(i)) return ranges.end(i);
  }
  return 0;
}

/**
 * @typedef {'toggle'|'back'|'forward'|'fullscreen'|'mute'|'captions'|'slower'|'faster'} KeyAction
 */

/**
 * The player action for a key press, or null (a key with Ctrl, Meta or Alt is the browser's).
 * @param {{ key: string, ctrlKey: boolean, metaKey: boolean, altKey: boolean }} e
 * @returns {KeyAction|null}
 */
export function keyAction(e) {
  if (e.ctrlKey || e.metaKey || e.altKey) return null;
  switch (e.key) {
    case ' ':
    case 'k':
    case 'K':
      return 'toggle';
    case 'ArrowLeft':
    case 'j':
    case 'J':
      return 'back';
    case 'ArrowRight':
    case 'l':
    case 'L':
      return 'forward';
    case 'f':
    case 'F':
      return 'fullscreen';
    case 'm':
    case 'M':
      return 'mute';
    case 'c':
    case 'C':
      return 'captions';
    case '<':
      return 'slower';
    case '>':
      return 'faster';
    default:
      return null;
  }
}

/** @param {string} sel @param {ParentNode} root @returns {HTMLElement|null} */
const q = (sel, root) => /** @type {HTMLElement|null} */ (root.querySelector(sel));

/**
 * Turns the server-rendered player into the Shuttle player.
 * @param {HTMLElement} root the `[data-player]` box
 * @param {{ announce?: (text: string) => void }} [opts] `announce` speaks a change to screen readers
 * @returns {{ toggle: () => void, seek: (seconds: number) => void }|null} null when the markup is not all there
 */
export function initPlayer(root, opts = {}) {
  const say = opts.announce || (() => {});
  const video = /** @type {HTMLVideoElement|null} */ (q('video[data-video]', root));
  const bar = q('[data-bar]', root);
  const big = q('[data-big]', root);
  const playBtn = q('[data-play]', root);
  const scrub = q('[data-scrub]', root);
  const played = q('[data-played]', root);
  const bufferedEl = q('[data-buffered]', root);
  const thumb = q('[data-thumb]', root);
  const timeEl = q('[data-time]', root);
  const muteBtn = q('[data-mute]', root);
  const volume = /** @type {HTMLInputElement|null} */ (q('[data-volume]', root));
  const speed = /** @type {HTMLSelectElement|null} */ (q('[data-speed]', root));
  const ccBtn = q('[data-captions-toggle]', root);
  const ccBox = q('[data-captions-box]', root);
  const ccText = q('[data-captions-text]', root);
  const fsBtn = q('[data-fullscreen]', root);
  if (!video || !bar || !playBtn || !scrub || !played || !bufferedEl || !thumb || !timeEl || !muteBtn || !volume || !speed || !fsBtn) {
    return null;
  }

  // The Shuttle controls take over from the browser's.
  video.controls = false;
  video.removeAttribute('controls');
  bar.hidden = false;
  const knownDuration = Number(scrub.getAttribute('aria-valuemax')) || 0;
  let started = false;
  let dragging = false;
  let shown = '';
  /** @type {ReturnType<typeof setTimeout>|undefined} */
  let idleTimer;

  const duration = () => (Number.isFinite(video.duration) && video.duration > 0 ? video.duration : knownDuration);

  /** @param {HTMLElement} btn @param {string} label */
  const relabel = (btn, label) => {
    btn.setAttribute('aria-label', label);
    btn.title = label;
  };
  /** @param {HTMLElement} btn @param {string} from @param {string} to */
  const swapIcon = (btn, from, to) => {
    const i = btn.querySelector('.n-icon');
    if (i) {
      i.classList.remove(`n-i-${from}`);
      i.classList.add(`n-i-${to}`);
    }
  };

  // --- Play and pause ---------------------------------------------------------------------
  const toggle = () => {
    if (video.paused || video.ended) {
      if (video.ended) video.currentTime = 0;
      void video.play().catch(() => {});
    } else {
      video.pause();
    }
  };

  let playState = 'play';
  const renderPlay = () => {
    const state = video.ended ? 'replay' : video.paused ? 'play' : 'pause';
    if (state !== playState) {
      swapIcon(playBtn, playState, state);
      playState = state;
    }
    relabel(playBtn, state === 'pause' ? 'Pause' : state === 'replay' ? 'Replay' : 'Play');
    if (big) big.hidden = started;
  };

  // --- Scrub bar, time ----------------------------------------------------------------------
  /** @param {number} t seconds (the position to show) */
  const renderTime = (t) => {
    const d = duration();
    const frac = d > 0 ? Math.min(1, Math.max(0, t / d)) : 0;
    played.style.width = `${frac * 100}%`;
    thumb.style.left = `${frac * 100}%`;
    const buf = d > 0 ? Math.min(1, bufferedEnd(video.buffered, t) / d) : 0;
    bufferedEl.style.width = `${buf * 100}%`;
    const sec = Math.floor(t);
    const key = `${sec}/${Math.floor(d)}`; // the text changes when the second or the length does
    if (key !== shown || dragging) {
      shown = key;
      timeEl.textContent = `${clock(t)} / ${clock(d)}`;
      scrub.setAttribute('aria-valuenow', String(sec));
      scrub.setAttribute('aria-valuetext', valueText(t, d));
    }
    if (d > 0) scrub.setAttribute('aria-valuemax', String(Math.round(d)));
  };
  const render = () => {
    renderPlay();
    renderTime(video.currentTime);
  };

  let frame = 0;
  const tick = () => {
    frame = 0;
    if (!dragging) renderTime(video.currentTime);
    if (!video.paused && !video.ended) frame = requestAnimationFrame(tick);
  };

  /** @param {number} seconds */
  const seek = (seconds) => {
    const d = duration();
    video.currentTime = Math.min(Math.max(0, seconds), d > 0 ? d : seconds);
    renderTime(video.currentTime);
  };
  /** @param {number} delta */
  const nudge = (delta) => seek(seekTo(video.currentTime, delta, duration()));

  /** @param {PointerEvent} e */
  const seekFromPointer = (e) => {
    const rect = scrub.getBoundingClientRect();
    if (rect.width <= 0) return;
    const frac = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    seek(frac * duration());
  };
  scrub.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || duration() <= 0) return;
    dragging = true;
    scrub.setPointerCapture(e.pointerId);
    seekFromPointer(e);
    e.preventDefault();
    scrub.focus({ preventScroll: true });
  });
  scrub.addEventListener('pointermove', (e) => {
    if (dragging) seekFromPointer(e);
  });
  const endDrag = () => {
    dragging = false;
    renderTime(video.currentTime);
  };
  scrub.addEventListener('pointerup', endDrag);
  scrub.addEventListener('pointercancel', endDrag);
  scrub.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const d = duration();
    let handled = true;
    if (e.key === 'ArrowUp') nudge(SEEK_SECONDS);
    else if (e.key === 'ArrowDown') nudge(-SEEK_SECONDS);
    else if (e.key === 'PageUp') nudge(d / 10);
    else if (e.key === 'PageDown') nudge(-d / 10);
    else if (e.key === 'Home') seek(0);
    else if (e.key === 'End') seek(d);
    else handled = false;
    if (handled) e.preventDefault();
  });

  // --- Volume -------------------------------------------------------------------------------
  let muteIcon = 'volume';
  const renderVolume = () => {
    const level = video.muted ? 0 : video.volume;
    volume.value = String(Math.round(level * 100));
    volume.setAttribute('aria-valuetext', video.muted ? 'Muted' : `${Math.round(video.volume * 100)}%`);
    muteBtn.setAttribute('aria-pressed', String(video.muted || video.volume === 0));
    const icon = video.muted || video.volume === 0 ? 'volume-off' : 'volume';
    if (icon !== muteIcon) {
      swapIcon(muteBtn, muteIcon, icon);
      muteIcon = icon;
    }
  };
  const toggleMute = () => {
    if (video.muted || video.volume === 0) {
      video.muted = false;
      if (video.volume === 0) video.volume = 0.5;
    } else {
      video.muted = true;
    }
    say(video.muted ? 'Muted' : 'Sound on');
  };
  volume.addEventListener('input', () => {
    const level = Number(volume.value) / 100;
    video.volume = level;
    video.muted = level === 0;
  });
  muteBtn.addEventListener('click', toggleMute);
  video.addEventListener('volumechange', renderVolume);

  // --- Speed --------------------------------------------------------------------------------
  /** @param {number} rate */
  const setSpeed = (rate) => {
    video.playbackRate = rate;
  };
  speed.addEventListener('change', () => setSpeed(Number(speed.value) || 1));
  video.addEventListener('ratechange', () => {
    const value = String(video.playbackRate);
    if ([...speed.options].some((o) => o.value === value)) speed.value = value;
  });

  // --- Captions -----------------------------------------------------------------------------
  let captionsOn = false;
  // The captions track (a chapters track may follow it).
  const track = Array.from(video.textTracks).find((t) => t.kind === 'captions' || t.kind === 'subtitles') || null;
  const renderCaptions = () => {
    let text = '';
    if (captionsOn && track && track.activeCues) {
      // A cue ends where the next one starts; at that instant only the new one shows.
      const now = video.currentTime;
      text = [...track.activeCues]
        .filter((c) => c.endTime > now + 0.001)
        .map((c) => /** @type {VTTCue} */ (c).text.replace(/<[^>]*>/g, '').trim())
        .filter(Boolean)
        .join('\n');
    }
    if (ccText) ccText.textContent = text;
    if (ccBox) ccBox.hidden = text === '';
  };
  const toggleCaptions = () => {
    if (!ccBtn || !track) return;
    captionsOn = !captionsOn;
    ccBtn.setAttribute('aria-pressed', String(captionsOn));
    renderCaptions();
    say(captionsOn ? 'Captions on' : 'Captions off');
  };
  if (track) {
    // "hidden" loads the cues without the browser drawing them: the player draws them above the bar.
    track.mode = 'hidden';
    track.addEventListener('cuechange', renderCaptions);
    video.addEventListener('seeked', renderCaptions);
  }
  if (ccBtn) ccBtn.addEventListener('click', toggleCaptions);

  // --- Full screen --------------------------------------------------------------------------
  const vendorVideo = /** @type {any} */ (video);
  const canFullscreen = Boolean(document.fullscreenEnabled) || typeof vendorVideo.webkitEnterFullscreen === 'function';
  if (!canFullscreen) fsBtn.hidden = true;
  const toggleFullscreen = () => {
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
    } else if (document.fullscreenEnabled) {
      void root.requestFullscreen().catch(() => {});
    } else if (typeof vendorVideo.webkitEnterFullscreen === 'function') {
      vendorVideo.webkitEnterFullscreen(); // iPhone: the video goes full screen with the system controls
    }
  };
  fsBtn.addEventListener('click', toggleFullscreen);
  document.addEventListener('fullscreenchange', () => {
    fsBtn.setAttribute('aria-pressed', String(document.fullscreenElement === root));
  });

  // --- Controls fade out while playing and untouched ---------------------------------------------
  const settle = () => {
    clearTimeout(idleTimer);
    if (!video.paused && !video.ended) {
      idleTimer = setTimeout(() => root.classList.add('is-idle'), IDLE_MS);
    }
  };
  const wake = () => {
    root.classList.remove('is-idle');
    settle();
  };
  for (const type of ['pointermove', 'pointerdown', 'focusin', 'keydown']) root.addEventListener(type, wake);
  root.addEventListener('pointerleave', () => {
    // A mouse leaving the player lets the controls fade sooner.
    if (!video.paused && !video.ended) {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => root.classList.add('is-idle'), 600);
    }
  });

  // --- Clicks on the picture and the big button --------------------------------------------------
  let revealOnly = false;
  video.addEventListener('pointerdown', (e) => {
    // On a touch screen, the first tap on a playing video shows the controls; the next one pauses.
    revealOnly = e.pointerType === 'touch' && root.classList.contains('is-idle');
  });
  video.addEventListener('click', () => {
    if (revealOnly) {
      revealOnly = false;
      return;
    }
    toggle();
  });
  if (big) big.addEventListener('click', toggle);
  playBtn.addEventListener('click', toggle);

  // --- Media events -------------------------------------------------------------------------
  video.addEventListener('play', () => {
    started = true;
    render();
    if (!frame) frame = requestAnimationFrame(tick);
    settle();
  });
  for (const type of ['pause', 'ended']) {
    video.addEventListener(type, () => {
      render();
      wake();
    });
  }
  for (const type of ['timeupdate', 'seeking', 'seeked', 'progress', 'durationchange', 'loadedmetadata']) {
    video.addEventListener(type, () => {
      if (!dragging) renderTime(video.currentTime);
    });
  }

  // --- Keys ---------------------------------------------------------------------------------
  /** @param {KeyboardEvent} e */
  const onKey = (e) => {
    if (e.defaultPrevented) return;
    const action = keyAction(e);
    if (!action) return;
    const t = e.target instanceof HTMLElement ? e.target : null;
    if (t) {
      if (t.isContentEditable || t.closest('dialog[open]')) return;
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName)) {
        // A level slider keeps its own arrows; the other keys still work from it.
        const range = t instanceof HTMLInputElement && t.type === 'range';
        if (!(range && action !== 'back' && action !== 'forward')) return;
      }
      // Tabs use the arrows; buttons and links use Space and Enter.
      if (t.closest('[role="tablist"]') && (action === 'back' || action === 'forward')) return;
      if (e.key === ' ' && t !== document.body && t.closest('button, a[href], summary, [role="tab"]')) return;
    }
    e.preventDefault();
    switch (action) {
      case 'toggle':
        toggle();
        break;
      case 'back':
        nudge(-SEEK_SECONDS);
        break;
      case 'forward':
        nudge(SEEK_SECONDS);
        break;
      case 'fullscreen':
        if (!fsBtn.hidden) toggleFullscreen();
        break;
      case 'mute':
        toggleMute();
        break;
      case 'captions':
        toggleCaptions();
        break;
      case 'slower':
      case 'faster': {
        const rate = nextSpeed(video.playbackRate, action === 'faster' ? 1 : -1);
        setSpeed(rate);
        speed.value = String(rate);
        say(`Speed ${rate}x`);
        break;
      }
    }
  };
  document.addEventListener('keydown', onKey);

  render();
  renderVolume();
  renderCaptions();
  return { toggle, seek };
}
