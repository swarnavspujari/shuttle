// @ts-check
/**
 * "Send link" for a video that has no link yet (recorded while no server was connected): which
 * action the review page and the library show, and what a stuck send says. Pure: the pages pass in
 * the video's stored jobs.
 */

/** @typedef {import('../shared/types.js').Job} Job */

/**
 * @typedef {Object} SendState
 * @property {'none'|'send'|'sending'|'waiting'|'failed'|'sent'} state
 *   - `none`: no server, the video is still being recorded, nothing was recorded (`failed`), or
 *     there is a link with nothing behind it and nothing to send: no send action.
 *   - `send`: no link and nothing sending it: show "Send link".
 *   - `sending`: the link is being made and the video sent: show progress and "Cancel".
 *   - `waiting`: sending (or keeping the link up to date) waits for the server: say why.
 *   - `failed`: the server refused this video: say so, with "Try again".
 *   - `sent`: the video has a link that works.
 * @property {string|null} code The error code behind `waiting` and `failed`.
 * @property {boolean} cancellable True while a send can be cancelled.
 */

/** Codes that never mean "the server is stuck": the daily transcript limit waits on its own. */
const QUIET = new Set(['E_AI_LIMIT']);

/** @param {Job} j @returns {boolean} */
const isOpen = (j) => j.state !== 'done' && j.state !== 'failed';

/**
 * A job that cannot go on until the server answers or the user acts: `waiting`, or `pending` again
 * after a failed try (backing off).
 * @param {Job|undefined} j
 * @returns {string|null} The error code, or null when the job is not stuck.
 */
function stuckCode(j) {
  if (!j || !isOpen(j) || !j.error || QUIET.has(j.error.code)) return null;
  if (j.state === 'waiting' || j.state === 'pending') return j.error.code;
  return null;
}

/**
 * True when the link shows the recording (the server says "almost ready" before that): a steps
 * capture once its steps were sent, a video once its file was (the live copy or a final one).
 * @param {{ kind: 'video'|'steps', remote: object|null, sentPatternVersion?: number }} video
 * @param {Job[]} jobs This video's jobs.
 * @returns {boolean}
 */
export function linkReady(video, jobs) {
  if (!video.remote) return false;
  if (video.kind === 'steps') {
    // Missing: sent by a version that did not keep the count.
    const sent = /** @type {{ sentSteps?: number }} */ (video.remote).sentSteps;
    return sent === undefined ? (video.sentPatternVersion ?? 0) > 0 : sent > 0;
  }
  if (/** @type {{ sentEditsVersion?: number }} */ (video.remote).sentEditsVersion !== undefined && /** @type {{ sentEditsVersion: number }} */ (video.remote).sentEditsVersion >= 0) return true;
  const live = jobs.find((j) => j.type === 'finish-live');
  return !live || live.state === 'done';
}

/** The jobs that make a new link work. */
const FIRST_SEND = new Set(['finish-live', 'publish']);

/**
 * @param {{ hasServer: boolean, recording: boolean, failed?: boolean, hasRemote: boolean,
 *   ready?: boolean, jobs: Job[] }} o `jobs` are this video's jobs; `failed`: the video's state is
 *   `failed`; `ready`: the link works (`linkReady`).
 * @returns {SendState}
 */
export function sendState({ hasServer, recording, failed = false, hasRemote, ready = true, jobs }) {
  if (!hasServer || recording || failed) return { state: 'none', code: null, cancellable: false };
  const create = jobs.find((j) => j.type === 'create-remote');
  if (create?.state === 'failed') return { state: 'failed', code: create.error?.code ?? null, cancellable: true };
  if (create && isOpen(create)) {
    // A cancelled send whose server copy is still to be deleted runs first.
    const remove = jobs.find((j) => j.type === 'delete-remote');
    const code = stuckCode(create) ?? stuckCode(remove);
    return code ? { state: 'waiting', code, cancellable: true } : { state: 'sending', code: null, cancellable: true };
  }
  if (!hasRemote) return { state: 'send', code: null, cancellable: false };
  for (const j of jobs) {
    const code = stuckCode(j);
    if (code) return { state: 'waiting', code, cancellable: false };
  }
  if (!ready) {
    const first = jobs.filter((j) => FIRST_SEND.has(j.type));
    const refused = first.find((j) => j.state === 'failed');
    if (refused) return { state: 'failed', code: refused.error?.code ?? null, cancellable: false };
    return { state: first.some(isOpen) ? 'sending' : 'none', code: null, cancellable: false };
  }
  return { state: 'sent', code: null, cancellable: false };
}

/**
 * What a stuck send says, and the one action that helps.
 * @param {string|null} code
 * @returns {{ text: string, action: 'retry'|'setup'|null }}
 */
export function sendProblem(code) {
  switch (code) {
    case 'E_SERVER_AUTH':
      return { text: "Your server didn't accept the owner key. Set up your server again to send this video.", action: 'setup' };
    case 'E_SERVER_NOT_SHUTTLE':
      return { text: "That server address isn't a Shuttle server. Set up your server again to send this video.", action: 'setup' };
    case 'E_SERVER_FULL':
      return { text: "Your server is full. Delete videos you don't need, then try again.", action: 'retry' };
    case 'E_SERVER_VERSION':
      return { text: 'Your server needs an update to work with this version of Shuttle. Update it, then try again.', action: 'retry' };
    case 'E_EXTENSION_OLD':
      return { text: 'Your server is newer than this copy of Shuttle. Update Shuttle to keep sending links.', action: 'retry' };
    case 'E_SERVER_REJECTED':
      return { text: "Your server didn't take this video.", action: 'retry' };
    case 'E_NOT_FOUND':
      return { text: "The video file isn't on this computer any more, so it can't be sent.", action: null };
    default:
      return { text: "Can't reach your server. Shuttle keeps trying.", action: 'retry' };
  }
}
