// @ts-check
import { pageName } from './pattern.js';
import { cleanLine, stripControl } from './text.js';
import { formatLongDate } from './time.js';

/**
 * `pattern.md`: the Pattern as Markdown with screenshots, for people (pattern-format 5.2).
 * @typedef {import('./pattern.js').Pattern} Pattern
 */

/**
 * Escapes Markdown special characters: a backslash before each of `\` `` ` `` `*` `_` `{` `}` `[`
 * `]` `<` `>` `(` `)` `#` `+` `!` `|`, and before `-` and `.` only at the start of a line.
 * @param {string} s
 * @returns {string}
 */
export function escapeMarkdown(s) {
  return String(s)
    .replace(/[\\`*_{}[\]<>()#+!|]/g, '\\$&')
    .replace(/^[-.]/gm, '\\$&');
}

/**
 * For addresses and page titles inside a sentence. Only what could start a link, a code span or
 * raw HTML is escaped, so an address like `/*​/home` stays readable.
 * @param {string} s
 * @returns {string}
 */
function escapeLoose(s) {
  return String(s).replace(/[\\`<>[\]]/g, '\\$&');
}

/**
 * A block quote that starts with a label; a text with several lines keeps them.
 * @param {string} label "Note", "Said" or a bug report's question.
 * @param {string} value
 * @returns {string}
 */
function quote(label, value) {
  const lines = cleanText(value).split('\n').map((line) => escapeMarkdown(line));
  return lines.map((line, i) => (i === 0 ? `> ${label}: ${line}` : `> ${line}`)).join('\n');
}

/**
 * @param {string} s
 * @returns {string} The text without control and direction characters; line breaks stay.
 */
function cleanText(s) {
  return stripControl(s).trim();
}

/**
 * @param {Pattern} p
 * @returns {string} The file text: `\n` line endings, one newline at the end.
 */
export function renderPatternMarkdown(p) {
  const text = (/** @type {unknown} */ s, max = 2048) => cleanLine(s, max);
  /** @type {string[]} */
  const blocks = [`# ${escapeMarkdown(text(p.title, 120))}`];

  const count = p.steps.length;
  const bug = p.report?.type === 'bug' ? p.report : null;
  const what = bug ? 'Bug report' : 'Pattern: step-by-step guide';
  const steps = bug && count === 0 ? '' : `${count} ${count === 1 ? 'step' : 'steps'} \u00b7 `;
  const head = [`${what} \u00b7 ${steps}recorded ${formatLongDate(p.createdAt)} with Shuttle`];
  if (p.video?.link) head.push(`Video: ${escapeLoose(text(p.video.link))}`);
  blocks.push(head.join('\n'));
  if (bug?.expected) blocks.push(quote('What I expected', bug.expected));
  if (bug?.actual) blocks.push(quote('What happened instead', bug.actual));
  if (bug && count > 0) blocks.push('The steps below show how to make the bug happen.');

  /** @type {string[]} */
  const facts = [];
  // The goal is the title unless the author wrote one: a bug report does not repeat it.
  if (p.goal && !(bug && p.goal === p.title)) facts.push(`**Goal:** ${escapeMarkdown(text(p.goal, 300))}`);
  if (p.startUrl) facts.push(`**Start at:** ${escapeLoose(text(p.startUrl))}`);
  const pre = p.preconditions.map((x) => text(x, 200)).filter((x) => x !== '');
  if (pre.length === 1) facts.push(`**Before you start:** ${escapeMarkdown(/** @type {string} */ (pre[0]))}`);
  else if (pre.length > 1) facts.push(['**Before you start:**', ...pre.map((x) => `- ${escapeMarkdown(x)}`)].join('\n'));
  if (facts.length > 0) blocks.push(facts.join('\n'));

  for (const step of p.steps) {
    if (step.section) blocks.push(`## Section: ${escapeMarkdown(text(step.section, 80))}`);
    const instruction = escapeMarkdown(text(step.instruction, 300));
    blocks.push(`## ${step.index}. ${instruction}`);
    if (step.redacted) blocks.push('The value was hidden when this was recorded.');
    // Said plainly, so a missing picture is not taken for a broken image or a lost file.
    blocks.push(step.screenshot ? `![Step ${step.index}: ${instruction}](${step.screenshot})` : 'No picture.');
    const page = `Page: ${escapeLoose(text(step.page.urlPattern || step.page.url))}`;
    blocks.push(step.after ? `${page}\nThen: the ${escapeLoose(pageName(step.after))} opens.` : page);
    if (step.note) blocks.push(quote('Note', step.note));
    if (step.said) blocks.push(quote('Said', text(step.said, 600)));
  }

  if (p.expectedResult) blocks.push(`**Done when:** ${escapeLoose(text(p.expectedResult, 300))}`);
  return `${blocks.join('\n\n')}\n`;
}
