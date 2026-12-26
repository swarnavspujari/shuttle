// @ts-check
import { redactText } from './redact.js';
import { cleanLine, truncate } from './text.js';

/**
 * File names and automatic titles (contracts 16.6).
 */

const RESERVED = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i;

/**
 * A name that is safe on Windows, macOS and Linux: characters Windows does not allow
 * (`<>:"/\|?*` and control characters) become `-`, and so do trailing dots and spaces. At most
 * 100 characters. Never empty.
 * @param {string} s
 * @returns {string}
 */
export function safeFileName(s) {
  let name = String(s ?? '')
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, '-')
    .replace(/^\s+/, '');
  name = truncate(name, 100).replace(/[. ]+$/, (run) => '-'.repeat(run.length));
  if (name === '') name = 'Shuttle video';
  if (RESERVED.test(name)) name = `${name}-`;
  return name;
}

/**
 * A page title as a video title: one line, without the unread counter some sites put in front
 * ("(3) Inbox"), at most 120 characters. The site name stays: in a library of videos from many
 * sites it says where the video was made.
 * @param {string|null|undefined} title
 * @returns {string} '' when nothing is left.
 */
export function titleFromPage(title) {
  const line = cleanLine(title ?? '', 1000).replace(/^\(\d+\+?\)\s*/, '').trim();
  return truncate(line, 120);
}

/**
 * The title a video gets before the author names it (screens 6): the recorded tab's title, else
 * "Screen recording", "Camera recording", "Tab recording" or, for steps only, "Steps on {host}".
 * A short date is added only when another video already has that title, and the time too when
 * that is taken as well.
 * @param {{ source: 'tab'|'screen'|'camera'|null, kind: 'video'|'steps', pageTitle?: string|null,
 *   host?: string, dateText: string, timeText?: string, existing?: string[],
 *   redaction?: { hideEmails: boolean, words: string[] } }} o `dateText` is a
 *   short date ("Dec 14"), `timeText` a time ("12:46 AM"), `existing` the other videos' titles,
 *   `redaction` the "hide" settings: nobody typed this title, so what they hide in a step's page
 *   title is hidden here too. A page title that is private as a whole is not used.
 * @returns {string} 1 to 120 characters.
 */
export function autoTitle({ source, kind, pageTitle, host, dateText, timeText, existing = [], redaction }) {
  // Hidden before it is cut: half an address would not be found.
  const shown = redaction ? redactText(cleanLine(pageTitle ?? '', 1000), redaction) : { text: pageTitle, kind: null };
  const fromPage = source === 'screen' || source === 'camera' || shown.kind !== null ? '' : titleFromPage(shown.text);
  const h = cleanLine(host ?? '');
  let base = fromPage;
  if (base === '') {
    if (kind === 'steps') base = h ? `Steps on ${h}` : 'Steps';
    else if (source === 'screen') base = 'Screen recording';
    else if (source === 'camera') base = 'Camera recording';
    else base = 'Tab recording';
  }
  const taken = new Set(existing.map((t) => cleanLine(t).toLowerCase()));
  const date = cleanLine(dateText);
  const time = cleanLine(timeText ?? '');
  /** @param {string} suffix */
  const make = (suffix) => (suffix ? `${truncate(base, 120 - suffix.length - 3)} (${suffix})` : truncate(base, 120));
  const tries = [make(''), ...(date ? [make(date)] : []), ...(date && time ? [make(`${date}, ${time}`)] : [])];
  for (const t of tries) if (!taken.has(t.toLowerCase())) return t;
  const last = /** @type {string} */ (tries[tries.length - 1]);
  for (let n = 2; ; n += 1) {
    const t = `${truncate(last, 120 - String(n).length - 1)} ${n}`;
    if (!taken.has(t.toLowerCase())) return t;
  }
}

/**
 * The title of a recording as it may go to the server: one that nobody typed has its private parts
 * hidden with the settings of now (it can be from an older version, or from before a word was added
 * to "also hide"). What the owner typed stays as typed.
 * @param {{ title: string, titleEdited?: boolean, source: 'tab'|'screen'|'camera'|null, kind: 'video'|'steps' }} rec
 * @param {{ hideEmails: boolean, words: string[] }} redaction
 * @returns {string}
 */
export function titleToSend(rec, redaction) {
  if (rec.titleEdited !== false) return rec.title;
  // An older version cut a long title before anything was hidden: half an address at the cut.
  const title = redaction.hideEmails ? rec.title.replace(/\S*@\S*\u2026(?= \(|$)/, '[hidden]') : rec.title;
  const shown = redactText(title, redaction);
  return shown.kind === null ? truncate(shown.text, 120) : autoTitle({ source: rec.source, kind: rec.kind, dateText: '' });
}
