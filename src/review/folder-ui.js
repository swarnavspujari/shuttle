// @ts-check
/**
 * The copies in the owner's folder, as the review page and the library show them (contracts 8.5):
 * the state of each copy, the one button that lets Shuttle save to the folder again, and "Save to
 * your folder".
 */

import { copyStatus } from '../lib/folder-copy.js';
import { send } from '../shared/messaging.js';
import { MSG, TARGET } from '../shared/protocol.js';
import { FOLDER_COPY_KEY } from '../shared/state.js';
import { getCopyFolder, listCopies } from '../store/folder-db.js';
import { EVERY_VISIT_HINT, allowFolder, isAllowed } from '../ui/folder-access.js';
import { ui } from './deps.js';
import { notice, withTooltip } from './widgets.js';

/** @typedef {import('../shared/types.js').FolderCopy} FolderCopy */

const { h, icon } = ui;
const TONES = { saved: '', waiting: ' n-badge-warn', failed: ' n-badge-danger' };

/** @param {string|null} videoId Null: go on with every copy that waits. */
const request = (videoId) => send(TARGET.SW, MSG.FOLDER_SAVE, { videoId }).then(() => true, () => false);

/**
 * @param {() => void} onChange Called when a copy or the folder changed.
 */
export async function followCopies(onChange) {
  /** @type {import('../shared/types.js').CopyFolder|null} */
  let folder = null;
  /** @type {Map<string, FolderCopy>} */
  let copies = new Map();

  const load = async () => {
    const [f, list] = await Promise.all([getCopyFolder(), listCopies()]);
    folder = f?.on ? f : null;
    copies = new Map(list.map((c) => [c.videoId, c]));
  };
  await load().catch(() => undefined);
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'session' && changes[FOLDER_COPY_KEY]) void load().then(onChange, () => undefined);
  });
  // The folder can be changed on the settings page while this one is open.
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) void load().then(onChange, () => undefined);
  });
  // A copy left behind by a crash, a closed document or a lost permission goes on when a page opens.
  if (folder && [...copies.values()].some((c) => c.state !== 'saved' && c.state !== 'failed' && c.problem !== 'preparing')) void request(null);

  /** The click on "Allow saving to …". */
  const allow = async () => {
    if (!folder) return;
    if (await allowFolder(folder)) await request(null);
    else ui.showToast(`Chrome didn't allow it. The copies wait until you allow saving to "${folder.name}".`);
  };
  /** @param {string} videoId */
  const statusOf = (videoId) => copyStatus(copies.get(videoId), folder);

  return {
    /** @returns {string|null} The folder's name, or null when the option is off. */
    folderName: () => folder?.name ?? null,
    statusOf,

    /**
     * The state of a copy, with the reason in its tooltip.
     * @param {string} videoId
     * @returns {HTMLElement|null}
     */
    badge(videoId) {
      const status = statusOf(videoId);
      if (!status) return null;
      const label = `${status.label}. ${status.detail}`;
      return withTooltip(
        h('span', { class: `n-badge lb-badge${TONES[status.state]}`, tabindex: '0', role: 'img', 'aria-label': label }, icon('folder'), status.label),
        status.detail,
      );
    },

    /**
     * What needs the owner: a copy that waits for Chrome's permission, or one that failed.
     * @param {string|null} videoId Null (the library): only the permission, once for all copies.
     * @returns {HTMLElement[]}
     */
    notices(videoId) {
      if (!folder) return [];
      const ids = videoId === null ? [...copies.keys()] : [videoId];
      const waiting = ids.filter((id) => statusOf(id)?.action === 'allow').length;
      if (waiting > 0) {
        const what = videoId !== null ? 'The copy is waiting.' : waiting === 1 ? '1 copy is waiting.' : `${waiting} copies are waiting.`;
        return [
          notice({
            tone: 'warn',
            text: `${what} ${EVERY_VISIT_HINT}`,
            action: { label: `Allow saving to ${folder.name}`, onClick: () => void allow() },
          }),
        ];
      }
      const status = videoId === null ? null : statusOf(videoId);
      if (videoId === null || status?.action !== 'retry') return [];
      return [
        notice({
          tone: status.state === 'failed' ? 'error' : 'warn',
          text: status.detail,
          action: { label: 'Try again', onClick: () => void request(videoId) },
        }),
      ];
    },

    /**
     * "Save to your folder". Runs in the click, so Chrome can be asked when it needs to be.
     * @param {string} videoId
     */
    async save(videoId) {
      if (!folder) return;
      const ok = (await isAllowed(folder)) || (await allowFolder(folder));
      // Queued also without the permission: the copy waits, and the page shows the button.
      const queued = await request(videoId);
      if (!queued) ui.showToast('Something went wrong. Try again.');
      else if (ok) ui.showToast(`Saving to "${folder.name}"`);
    },
  };
}
