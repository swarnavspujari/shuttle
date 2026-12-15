// @ts-check
/**
 * The review player (screens.md 6.2): plays the local file and skips the parts that are trimmed
 * or cut, so edits preview at once (contracts 9.4). Times shown are edited time.
 */

import { edits, time, ui } from './deps.js';
import { skipTarget } from './pure.js';
import { iconButton, setTooltip } from './widgets.js';

/** @typedef {import('../shared/types.js').Edits} Edits */
/** @typedef {import('../shared/types.js').Range} Range */
/** @typedef {import('../shared/types.js').Cue} Cue */

const { h, icon } = ui;
const FRAME_S = 1 / 30;
const SPEEDS = ['0.5', '1', '1.25', '1.5', '2'];

/**
 * @typedef {Object} Player
 * @property {HTMLElement} el
 * @property {HTMLVideoElement} video
 * @property {() => number} originalMs Current position on the original timeline.
 * @property {(ms: number) => void} seekOriginal
 * @property {(ms: number) => void} seekEdited
 * @property {(deltaS: number) => void} nudge Moves by edited seconds.
 * @property {() => void} toggle
 * @property {(dir: 1|-1) => void} frameStep
 * @property {() => void} toggleCaptions
 * @property {() => void} toggleFullscreen
 * @property {(e: Edits) => void} setEdits
 * @property {(cues: Cue[]|null) => void} setCues Cues in edited time; null hides the button.
 * @property {(src: string) => void} setSource Plays another file of the same timeline from the
 *   same place (a copy Chrome can seek in, once it exists).
 */

/**
 * @param {{ src: string, durationMs: number, edits: Edits, onTime: (originalMs: number) => void }} o
 * @returns {Player}
 */
export function createPlayer(o) {
  let current = o.edits;
  /** @type {Range[]} */
  let kept = edits.keptRanges(current, o.durationMs);
  /** @type {Cue[]|null} */
  let cues = null;
  let captionsOn = false;
  let started = false;

  const video = /** @type {HTMLVideoElement} */ (
    h('video', { class: 'n-player-video', preload: 'auto', playsinline: true, 'aria-label': 'Video' })
  );
  video.src = o.src;

  const big = h(
    'button',
    { type: 'button', class: 'n-player-big', 'aria-label': 'Play' },
    icon('play'),
  );
  const captionsBox = h('div', { class: 'n-player-captions', hidden: true }, h('span', {}, ''));
  const playBtn = iconButton({ icon: 'play', label: 'Play', onClick: () => toggle() });
  const timeEl = h('span', { class: 'n-player-time', 'aria-live': 'off' }, '0:00 / 0:00');
  const speed = /** @type {HTMLSelectElement} */ (
    h(
      'select',
      { class: 'n-player-speed rv-speed', 'aria-label': 'Speed' },
      ...SPEEDS.map((s) => h('option', { value: s }, `${s}x`)),
    )
  );
  speed.value = '1';
  speed.addEventListener('change', () => {
    video.playbackRate = Number(speed.value);
  });
  const ccBtn = iconButton({
    icon: 'captions',
    label: 'Captions',
    pressed: false,
    onClick: () => toggleCaptions(),
  });
  ccBtn.hidden = true;
  const fsBtn = iconButton({ icon: 'fullscreen', label: 'Full screen', onClick: () => toggleFullscreen() });

  const el = h(
    'div',
    { class: 'n-player rv-player' },
    video,
    captionsBox,
    big,
    h(
      'div',
      { class: 'n-player-bar' },
      h(
        'div',
        { class: 'n-player-controls' },
        playBtn,
        timeEl,
        h('span', { class: 'n-spacer' }),
        speed,
        ccBtn,
        fsBtn,
      ),
    ),
  );
  big.addEventListener('click', () => toggle());
  video.addEventListener('click', () => toggle());

  const originalMs = () => video.currentTime * 1000;
  const editedDuration = () => edits.editedDuration(current, o.durationMs);

  /** The edited time of the current position (the nearest kept time inside a cut). */
  const editedNow = () => {
    const t = originalMs();
    const e = edits.toEdited(t, current, o.durationMs);
    if (e !== null) return e;
    const target = skipTarget(t, kept);
    return target ? (edits.toEdited(target.seekMs, current, o.durationMs) ?? 0) : 0;
  };

  const render = () => {
    const playing = !video.paused && !video.ended;
    const playIcon = playBtn.querySelector('.n-icon');
    playIcon?.classList.toggle('n-i-play', !playing);
    playIcon?.classList.toggle('n-i-pause', playing);
    const label = playing ? 'Pause' : 'Play';
    playBtn.setAttribute('aria-label', label);
    setTooltip(playBtn, label);
    big.hidden = started || playing;
    timeEl.textContent = `${time.formatDuration(editedNow())} / ${time.formatDuration(editedDuration())}`;
    const cue = captionsOn && cues ? activeCue(cues, editedNow()) : null;
    captionsBox.hidden = !cue;
    const span = captionsBox.firstElementChild;
    if (span) span.textContent = cue ? cue.text : '';
  };

  /** Keeps the position inside the kept ranges. */
  const enforce = () => {
    const target = skipTarget(originalMs(), kept, 15);
    if (!target) return;
    if (target.ended) {
      if (!video.paused) video.pause();
      const end = (kept.at(-1)?.endMs ?? o.durationMs) / 1000;
      if (Math.abs(video.currentTime - end) > 0.05) video.currentTime = Math.max(0, end - 0.001);
    } else {
      video.currentTime = target.seekMs / 1000;
    }
  };

  const frameLoop = () => {
    enforce();
    o.onTime(originalMs());
    render();
    if (!video.paused) video.requestVideoFrameCallback(frameLoop);
  };

  video.addEventListener('play', () => {
    started = true;
    video.requestVideoFrameCallback(frameLoop);
    render();
  });
  for (const type of ['pause', 'seeked', 'timeupdate', 'loadedmetadata', 'ended']) {
    video.addEventListener(type, () => {
      if (type === 'timeupdate') enforce();
      o.onTime(originalMs());
      render();
    });
  }

  const atEnd = () => originalMs() >= (kept.at(-1)?.endMs ?? o.durationMs) - 60;

  const toggle = () => {
    if (video.paused || video.ended) {
      if (atEnd()) video.currentTime = (kept[0]?.startMs ?? 0) / 1000;
      enforce();
      void video.play().catch(() => undefined);
    } else {
      video.pause();
    }
  };

  /** @param {number} ms */
  const seekOriginal = (ms) => {
    video.currentTime = Math.min(Math.max(ms, 0), o.durationMs) / 1000;
    enforce();
    o.onTime(originalMs());
    render();
  };
  /** @param {number} ms */
  const seekEdited = (ms) => {
    const clamped = Math.min(Math.max(ms, 0), editedDuration());
    seekOriginal(edits.toOriginal(clamped, current, o.durationMs));
  };

  const toggleCaptions = () => {
    if (!cues) return;
    captionsOn = !captionsOn;
    ccBtn.setAttribute('aria-pressed', String(captionsOn));
    render();
  };
  const toggleFullscreen = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void el.requestFullscreen().catch(() => undefined);
  };

  if (kept[0] && kept[0].startMs > 0) video.currentTime = kept[0].startMs / 1000;
  render();

  return {
    el,
    video,
    originalMs,
    seekOriginal,
    seekEdited,
    nudge: (deltaS) => seekEdited(editedNow() + deltaS * 1000),
    toggle,
    frameStep: (dir) => {
      if (!video.paused) return;
      seekOriginal(originalMs() + dir * FRAME_S * 1000);
    },
    toggleCaptions,
    toggleFullscreen,
    setEdits: (e) => {
      current = e;
      kept = edits.keptRanges(current, o.durationMs);
      enforce();
      render();
    },
    setCues: (list) => {
      cues = list && list.length > 0 ? list : null;
      ccBtn.hidden = !cues;
      if (!cues) captionsOn = false;
      render();
    },
    setSource: (src) => {
      const at = video.currentTime;
      const playing = !video.paused && !video.ended;
      video.addEventListener(
        'loadedmetadata',
        () => {
          video.currentTime = at;
          if (playing) void video.play().catch(() => undefined);
        },
        { once: true },
      );
      video.src = src;
    },
  };
}

/**
 * @param {Cue[]} cues
 * @param {number} ms
 * @returns {Cue|null}
 */
function activeCue(cues, ms) {
  for (const cue of cues) if (cue.startMs <= ms && ms < cue.endMs) return cue;
  return null;
}
