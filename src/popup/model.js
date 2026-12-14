// @ts-check
/**
 * The popup's decisions, with no DOM and no `chrome.*` so they can be unit tested: which
 * notices show, when the one-time all-pages ask appears, what the Record button says.
 * Copy is verbatim from docs/product/screens.md section 1.
 */

/** @typedef {import('../shared/settings.js').Settings} Settings */
/** @typedef {import('../shared/types.js').ServerStatus} ServerStatus */

/**
 * @typedef {Object} Notice
 * @property {string} id
 * @property {'info'|'warn'|'danger'} tone
 * @property {string} text
 * @property {{ id: string, label: string }[]} actions
 */

/**
 * @typedef {Object} Formatters
 * @property {(ms: number) => string} date
 * @property {(ms: number) => string} time
 * @property {(ms: number) => string} duration
 * @property {(bytes: number) => string} bytes
 */

const SEVERITY = { danger: 0, warn: 1, info: 2 };
export const MAX_NOTICES = 2;

/**
 * @param {'tab'|'screen'|'camera'} source
 * @returns {string} The accessible name of the Record button (the source is spoken).
 */
export function recordLabel(source) {
  if (source === 'screen') return 'Record screen or window';
  if (source === 'camera') return 'Record camera only';
  return 'Record this tab';
}

/**
 * @param {string} shortcut From `chrome.commands.getAll()`, for example "Alt+Shift+R".
 * @returns {string[]} The keys, or an empty list when no shortcut is set.
 */
export function splitShortcut(shortcut) {
  return (shortcut ?? '')
    .split('+')
    .map((key) => key.trim())
    .filter(Boolean);
}

/**
 * The source the popup shows: a restricted page cannot be recorded as "This tab".
 * @param {'tab'|'screen'|'camera'} saved
 * @param {boolean} restricted
 * @returns {'tab'|'screen'|'camera'}
 */
export function effectiveSource(saved, restricted) {
  return restricted && saved === 'tab' ? 'screen' : saved;
}

/**
 * Whether the one-time "Keep your camera and controls with you" panel shows instead of starting
 * (contracts 3.6, screens.md 1.8).
 * @param {{ kind: 'video'|'steps', source: 'tab'|'screen'|'camera', cameraOn: boolean,
 *   captureSteps: boolean, granted: boolean, asked: boolean }} o
 * @returns {boolean}
 */
export function needsAllSitesAsk({ kind, source, cameraOn, captureSteps, granted, asked }) {
  if (granted || asked) return false;
  if (kind === 'steps') return true;
  return source === 'tab' && (cameraOn || captureSteps);
}

/**
 * Whether the line "Your camera and controls stay on this site only." shows under the toggles
 * (tab mode, camera or Capture steps on, all-pages access not granted, the ask already shown).
 * @param {{ source: 'tab'|'screen'|'camera', cameraOn: boolean, captureSteps: boolean,
 *   granted: boolean, asked: boolean }} o
 * @returns {boolean}
 */
export function showSiteOnlyLine({ source, cameraOn, captureSteps, granted, asked }) {
  return source === 'tab' && (cameraOn || captureSteps) && !granted && asked;
}

/**
 * @param {PermissionState|null} mic
 * @param {PermissionState|null} camera
 * @returns {'ready'|'ask'|'blocked'} 1.1, 1.4 (Chrome has not been asked yet), or 1.4 denied.
 */
export function devicePermissionState(mic, camera) {
  if (mic === 'denied') return 'blocked';
  if (mic === 'prompt' || camera === 'prompt') return 'ask';
  return 'ready';
}

/**
 * @param {{ code: string, at: number }|null} lastError
 * @returns {Notice|null}
 */
function errorNotice(lastError) {
  if (!lastError) return null;
  if (lastError.code === 'E_CAPTURE_FAILED') {
    return {
      id: 'capture-failed',
      tone: 'danger',
      text: "Shuttle couldn't start recording. Close other apps that record the screen, then try again.",
      actions: [],
    };
  }
  if (lastError.code === 'E_INTERNAL') {
    return { id: 'internal', tone: 'danger', text: 'Something went wrong. Try again.', actions: [] };
  }
  return null;
}

/**
 * The notices that stack above the source picker (screens.md 1.7), most severe first, at most
 * two.
 * @param {{
 *   lastError: { code: string, at: number }|null,
 *   recovered: { id: string, createdAt: number, durationMs: number }|null,
 *   configured: boolean,
 *   serverStatus: ServerStatus|null,
 *   freeBytes: number|null,
 *   diskWarnBytes: number,
 *   fmt: Formatters,
 * }} c
 * @returns {Notice[]}
 */
export function pickNotices(c) {
  /** @type {Notice[]} */
  const list = [];
  const failed = errorNotice(c.lastError);
  if (failed) list.push(failed);

  if (c.recovered) {
    const when = `${c.fmt.date(c.recovered.createdAt)} at ${c.fmt.time(c.recovered.createdAt)}`;
    list.push({
      id: 'recovered',
      tone: 'warn',
      text: `A recording was cut short on ${when} (${c.fmt.duration(c.recovered.durationMs)}). It's saved.`,
      actions: [
        { id: 'open-recovered', label: 'Open' },
        { id: 'delete-recovered', label: 'Delete' },
      ],
    });
  }

  const status = c.configured ? c.serverStatus : null;
  if (status) {
    const usage = status.usage;
    const full =
      status.code === 'E_SERVER_FULL' || (usage !== null && usage.capBytes > 0 && usage.bytes >= usage.capBytes);
    if (status.code === 'E_SERVER_AUTH') {
      list.push({
        id: 'server-auth',
        tone: 'danger',
        text: "Your server didn't accept the owner key.",
        actions: [{ id: 'open-setup', label: 'Fix it' }],
      });
    } else if (full && usage) {
      list.push({
        id: 'server-full',
        tone: 'danger',
        text: `Your server is full (${c.fmt.bytes(usage.bytes)} of ${c.fmt.bytes(usage.capBytes)}). New videos stay on this computer until you free up space.`,
        actions: [{ id: 'open-library', label: 'Open library' }],
      });
    } else if (status.code === 'E_SERVER_VERSION') {
      list.push({
        id: 'server-version',
        tone: 'warn',
        text: 'Your server needs an update to work with this version of Shuttle.',
        actions: [{ id: 'open-update', label: 'How to update' }],
      });
    } else if (status.code === 'E_EXTENSION_OLD') {
      // A newer server: the extension is the one to update, never the server.
      list.push({
        id: 'extension-version',
        tone: 'warn',
        text: 'Your server is newer than this copy of Shuttle. Update Shuttle to keep sending links.',
        actions: [],
      });
    } else if (status.code === 'E_SERVER_UNREACHABLE' || (!status.ok && status.code === null)) {
      list.push({
        id: 'server-unreachable',
        tone: 'info',
        text: "Can't reach your server. You can still record; we'll send it later.",
        actions: [],
      });
    } else if (usage && usage.capBytes > 0 && usage.bytes / usage.capBytes >= 0.9) {
      list.push({
        id: 'server-almost-full',
        tone: 'warn',
        text: `Your server is almost full: ${c.fmt.bytes(usage.bytes)} of ${c.fmt.bytes(usage.capBytes)} used.`,
        actions: [{ id: 'open-library', label: 'Open library' }],
      });
    }
  }

  if (c.freeBytes !== null && c.freeBytes < c.diskWarnBytes) {
    list.push({
      id: 'disk-low',
      tone: 'warn',
      text: `This computer has ${c.fmt.bytes(c.freeBytes)} free. Long videos may stop early.`,
      actions: [],
    });
  }

  return list
    .map((notice, order) => ({ notice, order }))
    .sort((a, b) => SEVERITY[a.notice.tone] - SEVERITY[b.notice.tone] || a.order - b.order)
    .slice(0, MAX_NOTICES)
    .map(({ notice }) => notice);
}

/**
 * @param {import('../shared/types.js').RecState} rec
 * @returns {string} The heading of the recording view.
 */
export function recordingHeading(rec) {
  if (rec.kind === 'steps') return 'Capturing steps';
  if (rec.state === 'paused') return 'Paused';
  if (rec.state === 'starting' || rec.state === 'countdown') return 'Getting ready';
  if (rec.state === 'stopping' || rec.state === 'stopped') return 'Finishing up';
  return 'Recording';
}

/**
 * @param {number} count
 * @returns {string} "1 step" or "6 steps".
 */
export function stepsText(count) {
  return count === 1 ? '1 step' : `${count} steps`;
}

/**
 * @param {'tab'|'screen'|'camera'|null} source
 * @returns {string}
 */
export function sourceName(source) {
  if (source === 'screen') return 'Screen or window';
  if (source === 'camera') return 'Camera only';
  return 'This tab';
}
