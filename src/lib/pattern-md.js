// @ts-check
import { pageName } from './pattern.js';
import { cleanLine } from './text.js';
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
 * @param {Pattern} p
 * @returns {string} The file text: `\n` line endings, one newline at the end.
 */
export function renderPatternMarkdown(p) {
  const text = (/** @type {unknown} */ s, max = 2048) => cleanLine(s, max);
  /** @type {string[]} */
  const blocks = [`# ${escapeMarkdown(text(p.title, 120))}`];

  const count = p.steps.length;
  const head = [`Pattern: step-by-step guide \u00b7 ${count} ${count === 1 ? 'step' : 'steps'} \u00b7 recorded ${formatLongDate(p.createdAt)} with Shuttle`];
  if (p.video?.link) head.push(`Video: ${escapeLoose(text(p.video.link))}`);
  blocks.push(head.join('\n'));

  /** @type {string[]} */
  const facts = [];
  if (p.goal) facts.push(`**Goal:** ${escapeMarkdown(text(p.goal, 300))}`);
  if (p.startUrl) facts.push(`**Start at:** ${escapeLoose(text(p.startUrl))}`);
  const pre = p.preconditions.map((x) => text(x, 200)).filter((x) => x !== '');
  if (pre.length === 1) facts.push(`**Before you start:** ${escapeMarkdown(/** @type {string} */ (pre[0]))}`);
  else if (pre.length > 1) facts.push(['**Before you start:**', ...pre.map((x) => `- ${escapeMarkdown(x)}`)].join('\n'));
  if (facts.length > 0) blocks.push(facts.join('\n'));

  for (const step of p.steps) {
    const instruction = escapeMarkdown(text(step.instruction, 300));
    blocks.push(`## ${step.index}. ${instruction}`);
    if (step.redacted) blocks.push('The value was hidden when this was recorded.');
    // Said plainly, so a missing picture is not taken for a broken image or a lost file.
    blocks.push(step.screenshot ? `![Step ${step.index}: ${instruction}](${step.screenshot})` : 'No picture.');
    const page = `Page: ${escapeLoose(text(step.page.urlPattern || step.page.url))}`;
    blocks.push(step.after ? `${page}\nThen: the ${escapeLoose(pageName(step.after))} opens.` : page);
  }

  if (p.expectedResult) blocks.push(`**Done when:** ${escapeLoose(text(p.expectedResult, 300))}`);
  return `${blocks.join('\n\n')}\n`;
}
