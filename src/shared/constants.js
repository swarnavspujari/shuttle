// @ts-check
/**
 * Constants shared by every part of the extension (section 16.3 of docs/contracts.md).
 *
 * This file is web-accessible (the step-capture script imports it in the page's isolated world),
 * so it holds plain values only and imports nothing.
 */

export const API_VERSION = 1;
/** The extension version (manifest.json `version`; a unit test keeps them equal). The offscreen document has no `chrome.runtime.getManifest`. */
export const APP_VERSION = '0.2.0';
export const PART_SIZE = 8 * 1024 * 1024;
export const MAX_DURATION_MS = 7_200_000;
export const LAST_MINUTES_WARN_MS = 300_000;
export const SEGMENT_MS = 30_000;
export const CHUNK_MS = 1000;
/**
 * What the recorder writes, best first. H.264 in WebM comes first: WebM reaches the disk frame by
 * frame, so long key frame intervals (smaller files) cost nothing on a crash, and the tidy pass
 * copies the H.264 into an MP4 that plays everywhere (docs/contracts.md 9.2).
 */
export const MIME_PREFERENCE = Object.freeze([
  'video/webm;codecs=avc1.640028,opus',
  'video/mp4;codecs=avc1.640028,mp4a.40.2',
  'video/mp4;codecs=avc1,mp4a.40.2',
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
]);
export const SEGMENT_MIME = 'audio/wav';
export const PCM_SAMPLE_RATE = 16_000;
export const PASSWORD_ITERATIONS = 600_000;
export const PASSWORD_SALT_BYTES = 16;
/** Bubble diameter as a share of the output height (screen mode). */
export const BUBBLE_DIAMETER = Object.freeze({ S: 0.14, M: 0.2, L: 0.28 });
export const QUALITY = Object.freeze({
  standard: Object.freeze({ width: 1280, height: 720, bps: 700_000 }),
  high: Object.freeze({ width: 1920, height: 1080, bps: 1_200_000 }),
  highest: Object.freeze({ width: 3840, height: 2160, bps: 4_000_000 }),
});
export const AUDIO_BPS = 64_000;
export const DISK_WARN_BYTES = 2_000_000_000;
export const DISK_STOP_BYTES = 300_000_000;
export const CAPTURE_MIN_GAP_MS = 500;
export const ANNOUNCE_GAP_MS = 2000;
export const NAVIGATE_SETTLE_MS = 1500;
export const MAX_STEPS = 300;
export const STEP_SHOT_MAX_WIDTH = 1600;
export const EDIT_SAVE_DELAY_MS = 2000;
export const UNDO_LIMIT = 50;
export const OFFSCREEN_IDLE_MS = 60_000;
export const PASSWORD_ALPHABET = '23456789abcdefghjkmnpqrstuvwxyz';
export const PASSWORD_LENGTH = 12;
export const RESTRICTED_SCHEMES = Object.freeze([
  'chrome:',
  'chrome-extension:',
  'chrome-untrusted:',
  'devtools:',
  'edge:',
  'about:',
  'view-source:',
  'data:',
  'javascript:',
]);
export const RESTRICTED_HOSTS = Object.freeze(['chromewebstore.google.com', 'chrome.google.com']);

/**
 * Extension-relative paths of the entry points. The package script fails when one of them is
 * not in the zip.
 */
export const PATHS = Object.freeze({
  serviceWorker: 'src/sw/service-worker.js',
  offscreen: 'src/offscreen/offscreen.html',
  popup: 'src/popup/popup.html',
  review: 'src/review/review.html',
  library: 'src/library/library.html',
  setup: 'src/setup/setup.html',
  options: 'src/options/options.html',
  welcome: 'src/welcome/welcome.html',
  recorder: 'src/recorder/recorder.html',
  pill: 'src/page/frames/pill.html',
  bubble: 'src/page/frames/bubble.html',
  countdown: 'src/page/frames/countdown.html',
  hostScript: 'src/page/host.js',
  stepsScript: 'src/page/steps.js',
});

/**
 * Badge colors (section 3.3): the light-theme values of the tokens in src/ui/tokens.css. The
 * badge API needs literal colors, so they are copied here. Keep them in step with tokens.css.
 */
export const BADGE_COLORS = Object.freeze({
  recStrong: '#cd2b31', // --rec-strong
  accentText: '#2357c4', // --accent-text
  muted: '#5c5f66', // --muted
  danger: '#c0262d', // --danger
});
