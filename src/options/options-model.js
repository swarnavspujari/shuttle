// @ts-check
/**
 * Pure parts of the options page: the words list and the text of the read-only rows.
 * Copy is verbatim from docs/product/screens.md section 10.
 */

import { MAX_HIDE_WORDS, MAX_HIDE_WORD_LENGTH } from '../shared/settings.js';

/**
 * @param {string} text Comma-separated words from the field.
 * @returns {string[]} Trimmed words, no empty ones, none longer than 40 characters, at most 50,
 *   without repeats (compared in lower case).
 */
export function parseHideWords(text) {
  /** @type {string[]} */
  const words = [];
  const seen = new Set();
  for (const part of text.split(',')) {
    const word = part.trim().slice(0, MAX_HIDE_WORD_LENGTH).trim();
    const key = word.toLowerCase();
    if (word === '' || seen.has(key)) continue;
    seen.add(key);
    words.push(word);
    if (words.length === MAX_HIDE_WORDS) break;
  }
  return words;
}

/**
 * @param {string[]} words
 * @returns {string} The words as the field shows them.
 */
export function formatHideWords(words) {
  return words.join(', ');
}

/**
 * @param {{ name: string, shortcut?: string }[]} commands From `chrome.commands.getAll()`.
 * @returns {string} "Start or stop: Alt+Shift+R. Pause: Alt+Shift+P."
 */
export function shortcutsText(commands) {
  /** @param {string} name */
  const key = (name) => commands.find((c) => c.name === name)?.shortcut || 'Not set';
  return `Start or stop: ${key('toggle-recording')}. Pause: ${key('toggle-pause')}.`;
}

/**
 * @param {string|null} host
 * @returns {string}
 */
export function serverText(host) {
  return host ? `Connected to ${host}` : 'Not connected';
}

/** @typedef {import('../shared/types.js').RetentionDays} RetentionDays */

/** The choices of "Remove videos after" (never is the default: deleting can't be undone). */
export const RETENTION_CHOICES = Object.freeze(
  /** @type {{ value: RetentionDays, label: string, period: string }[]} */ ([
    { value: null, label: 'Never', period: '' },
    { value: 30, label: '30 days', period: '30 days' },
    { value: 90, label: '90 days', period: '90 days' },
    { value: 365, label: '1 year', period: '1 year' },
  ]),
);

/**
 * @param {RetentionDays} days
 * @returns {string} "30 days", "90 days", "1 year", or "" for never.
 */
export function retentionPeriod(days) {
  return RETENTION_CHOICES.find((c) => c.value === days)?.period ?? '';
}

/**
 * @param {RetentionDays} days
 * @param {{ videos: number, bytes: number }|null} preview What the rule would remove now, or null
 *   when that could not be read.
 * @param {(bytes: number) => string} formatBytes
 * @returns {string} The line under the setting.
 */
export function retentionPreviewText(days, preview, formatBytes) {
  if (days === null) return 'Videos stay on your server until you delete them.';
  if (!preview) return '';
  if (preview.videos === 0) return 'Nothing to remove yet.';
  return `Would remove ${preview.videos} ${preview.videos === 1 ? 'video' : 'videos'}, ${formatBytes(preview.bytes)}.`;
}

/**
 * The confirmation shown when the rule is turned on. The first three sentences are the ones in
 * docs/product/screens.md; the last says what it would remove now, when that is known.
 * @param {30|90|365} days
 * @param {{ videos: number, bytes: number }|null} preview
 * @param {(bytes: number) => string} formatBytes
 * @returns {{ title: string, body: string, confirmLabel: string, cancelLabel: string, danger: true }}
 */
export function retentionConfirm(days, preview, formatBytes) {
  const period = retentionPeriod(days);
  const now = preview && preview.videos > 0 ? ` ${retentionPreviewText(days, preview, formatBytes)}` : '';
  return {
    title: `Remove videos after ${period}?`,
    body: `Videos older than ${period} will be deleted from your server. Steps, pictures and transcripts stay. This can't be undone.${now}`,
    confirmLabel: 'Turn on',
    cancelLabel: 'Cancel',
    danger: true,
  };
}

/**
 * The sites Shuttle holds access to besides the all-pages access: the ones **Check steps** was
 * given for a Pattern's own sites. Turning the all-pages switch off takes these back too. Your
 * server's address stays (Shuttle needs it to send and list videos).
 * @param {readonly string[]} granted `chrome.permissions.getAll().origins`.
 * @param {string|null} serverOrigin The connected server's origin, or null.
 * @returns {string[]} Match patterns to remove.
 */
export function siteGrantsToRemove(granted, serverOrigin) {
  const server = serverOrigin ? `${serverOrigin}/*` : null;
  return granted.filter((pattern) => /^(https?|\*|file):\/\//.test(pattern) && pattern !== server);
}
