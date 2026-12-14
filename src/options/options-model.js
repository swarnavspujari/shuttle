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
