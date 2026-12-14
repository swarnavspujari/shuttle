// @ts-check
/**
 * The quiet "Your server needs an update." note: what it shows when the server is older than the
 * extension can use (`src/lib/server-version.js`). The popup adds `updateCommands()` under its own
 * notice; the setup page shows the whole `serverUpdateNote()` when a server is connected.
 */

import { SERVER_UPDATE_COMMANDS } from '../lib/server-version.js';
import { codeBlock } from '../setup/code-block.js';
import { h } from '../ui/dom.js';
import { icon } from '../ui/icon.js';

export const NOTE_TEXT = 'Your server needs an update.';
export const NOTE_HELP = 'In the folder where you set it up, run:';

/** @returns {HTMLElement} The two commands, with a Copy button. */
export function updateCommands() {
  return codeBlock(SERVER_UPDATE_COMMANDS, 'Commands to update your server');
}

/** @returns {HTMLElement} The note for the setup page: the sentence, where to run, and the commands. */
export function serverUpdateNote() {
  return h(
    'div',
    { class: 'n-notice n-notice-warn setup-note', 'data-notice': 'server-version', role: 'note' },
    icon('warning'),
    h('div', { class: 'setup-note-body' }, h('p', { class: 'n-strong' }, NOTE_TEXT), h('p', {}, NOTE_HELP), updateCommands()),
  );
}
