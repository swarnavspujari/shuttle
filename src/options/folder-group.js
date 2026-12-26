// @ts-check
/**
 * Options: "Also save a copy to a folder" (contracts 8.5). Off by default; the owner picks the
 * folder with Chrome's picker.
 */

import { send } from '../shared/messaging.js';
import { MSG, TARGET } from '../shared/protocol.js';
import { getCopyFolder } from '../store/folder-db.js';
import { h } from '../ui/dom.js';
import { EVERY_VISIT_HINT, allowFolder, isAllowed, pickCopyFolder, turnOffCopies } from '../ui/folder-access.js';
import { icon } from '../ui/icon.js';
import { announce } from '../ui/live.js';

/** The copies that wait go on (the folder or its permission changed). */
const goOn = () => void send(TARGET.SW, MSG.FOLDER_SAVE, { videoId: null }).catch(() => undefined);

/**
 * @param {{ toggleRow: (o: { label: string, hint?: string, checked: boolean, id?: string,
 *   onChange: (on: boolean, input: HTMLInputElement) => void }) => HTMLElement, onSaved: () => void }} o
 * @returns {Promise<HTMLElement[]>} The rows of the group.
 */
export async function folderRows({ toggleRow, onSaved }) {
  const stored = await getCopyFolder().catch(() => null);
  let folder = stored?.on ? stored : null;
  const name = h('span', { class: 'opt-label opt-folder-name' });
  const note = h('span', { class: 'n-hint' });
  const allowBtn = h('button', { type: 'button', class: 'n-btn n-btn-primary', onclick: () => void allow() });
  const change = h('button', { type: 'button', class: 'n-btn', onclick: () => void pick() }, 'Change folder');
  const row = h('div', { class: 'opt-row' }, icon('folder'), h('div', { class: 'opt-text' }, name, note), allowBtn, change);

  const show = async () => {
    row.hidden = !folder;
    if (!folder) return;
    const ok = await isAllowed(folder);
    name.textContent = folder.name;
    note.textContent = ok
      ? 'If you change the folder, copies in the old one stay there and are not updated any more.'
      : `Chrome needs your permission again. ${EVERY_VISIT_HINT}`;
    allowBtn.textContent = `Allow saving to ${folder.name}`;
    allowBtn.hidden = ok;
  };

  /** @returns {Promise<boolean>} True when a folder was picked. */
  const pick = async () => {
    try {
      const picked = await pickCopyFolder();
      if (!picked) return false;
      folder = picked;
    } catch {
      announce("Couldn't use that folder. Pick another one.", { assertive: true });
      return false;
    }
    await show();
    onSaved();
    goOn();
    return true;
  };
  const allow = async () => {
    if (folder && (await allowFolder(folder))) {
      goOn();
      onSaved();
      change.focus();
    } else announce('Chrome did not allow it', { assertive: true });
    await show();
  };

  const toggle = toggleRow({
    label: 'Also save a copy to a folder',
    hint: 'Anything that syncs the folder, such as Google Drive, uploads the copies. Pick a folder inside a drive: Chrome refuses a whole drive.',
    checked: folder !== null,
    id: 'opt-folder',
    onChange: (on, input) => {
      if (on) void pick().then((ok) => (input.checked = ok));
      else {
        void turnOffCopies().then(async () => {
          folder = null;
          await show();
          onSaved();
        });
      }
    },
  });
  await show();
  return [toggle, row];
}
