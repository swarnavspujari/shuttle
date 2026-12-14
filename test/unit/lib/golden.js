// @ts-check
import { readFileSync } from 'node:fs';

/**
 * The worked example of docs/product/pattern-format.md section 5, read straight from the document
 * so the golden tests cannot drift from it.
 */
const DOC = readFileSync(new URL('../../../docs/product/pattern-format.md', import.meta.url), 'utf8').replaceAll('\r\n', '\n');

/**
 * @param {string} heading Start of the section heading, e.g. "### 5.1".
 * @param {string} fence The code fence language.
 * @returns {string} The first fenced block of that language after the heading.
 */
function block(heading, fence) {
  const from = DOC.indexOf(`\n${heading}`);
  if (from < 0) throw new Error(`section ${heading} not found`);
  const open = DOC.indexOf(`\`\`\`${fence}\n`, from);
  const start = open + fence.length + 4;
  const end = DOC.indexOf('\n```\n', start);
  return DOC.slice(start, end + 1);
}

/** The Pattern of 5.1, parsed. @type {import('../../../src/lib/pattern.js').Pattern} */
export const GOLDEN_PATTERN = JSON.parse(block('### 5.1', 'json'));
/** The expected `pattern.md` of 5.2. */
export const GOLDEN_MD = block('### 5.2', 'markdown');
/** The expected "Copy for AI" text of 5.3. */
export const GOLDEN_AI = block('### 5.3', 'markdown');

/** The three transcript lines of 5.3, as cues in edited time. */
export const GOLDEN_TRANSCRIPT = {
  version: /** @type {const} */ (1),
  language: 'en',
  durationMs: 177000,
  cues: [
    { startMs: 0, endMs: 7000, text: "Today I'll show you how to make a storage bucket for our team videos." },
    { startMs: 8000, endMs: 23000, text: 'First, log in to the Cloudflare dashboard, then open R2 Object Storage in the sidebar.' },
    { startMs: 24000, endMs: 40000, text: "Click Create bucket, give it a name, and press Enter. That's it." },
  ],
};

/** The inputs of `renderAiText` for the example (5.3: `filesBase` is the link). */
export const GOLDEN_AI_OPTIONS = {
  title: GOLDEN_PATTERN.title,
  createdAt: GOLDEN_PATTERN.createdAt,
  durationMs: 177000,
  transcript: GOLDEN_TRANSCRIPT,
  link: 'https://shuttle.acme.workers.dev/v/Q2xhdWRlRm9sbG93c1N0ZXBz',
  filesBase: 'https://shuttle.acme.workers.dev/v/Q2xhdWRlRm9sbG93c1N0ZXBz',
  viewport: GOLDEN_PATTERN.viewport,
};
