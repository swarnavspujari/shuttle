// @ts-check
/**
 * Executable forms of a Pattern (docs/product/pattern-format.md 6): a Playwright test
 * (`toPlaywright`) and a Chrome DevTools Recorder file (`toRecorderJson`). Pure functions of the
 * Pattern object; both are generated text that a person reviews before they run it.
 *
 * Page text (names, values, addresses) is data, never code: it only ever enters the Playwright
 * file as a quoted string literal (`jsString`) or in a one-line `//` comment (`oneLine`), and the
 * Recorder file is built with `JSON.stringify`. A value that was hidden when recording is never
 * written: the Playwright test reads it from an environment variable named in a comment.
 */

import { urlPatternSource } from './replay-check.js';

/** @typedef {import('./pattern.js').Pattern} Pattern */
/** @typedef {import('./pattern.js').PatternStep} PatternStep */
/** @typedef {import('./replay-check.js').CheckSelector} Selector */

/** Control, line-break and direction characters (never allowed in a string literal or comment). */
const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;

/**
 * A JavaScript string literal in single quotes for any text: quotes, backslashes, backticks,
 * `${` and line breaks cannot end it or start code.
 * @param {string} s
 * @returns {string}
 */
export function jsString(s) {
  const body = String(s ?? '').replace(/[\\'\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, (c) => {
    if (c === '\\') return '\\\\';
    if (c === "'") return "\\'";
    if (c === '\n') return '\\n';
    if (c === '\r') return '\\r';
    if (c === '\t') return '\\t';
    return `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`;
  });
  return `'${body}'`;
}

/**
 * Text for a `//` comment: one line, no control or direction characters.
 * @param {string|null|undefined} s
 * @returns {string}
 */
export function oneLine(s) {
  return String(s ?? '').replace(UNSAFE, ' ').replace(/\s+/g, ' ').trim();
}

/** @param {string} s @returns {boolean} True for an address with a hidden or unknown part. */
const hasHidden = (s) => /\[hidden\]|%5Bhidden%5D/i.test(s);

/**
 * The environment variable of a value that was hidden: SHUTTLE_ + the field name in capitals.
 * @param {string} field
 * @param {Set<string>} used Names taken so far (a repeated name gets _2, _3, ...).
 * @param {number} index Step number, for a field with no usable name.
 * @returns {string}
 */
function envName(field, used, index) {
  const base = field.normalize('NFKD').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').toUpperCase().slice(0, 40);
  const stem = `SHUTTLE_${base === '' || base === 'HIDDEN' ? `STEP_${index}` : base}`;
  let name = stem;
  for (let n = 2; used.has(name); n += 1) name = `${stem}_${n}`;
  used.add(name);
  return name;
}

// ---------------------------------------------------------------------------------------------
// Playwright
// ---------------------------------------------------------------------------------------------

/**
 * The locator of one selector, as code.
 * @param {string} base `page`, or `page.frameLocator(...)`.
 * @param {Selector} sel
 * @returns {string}
 */
function locatorCode(base, sel) {
  /** @type {string} */
  let code;
  switch (sel.kind) {
    case 'role': {
      const cut = (sel.name ?? '').endsWith('…');
      const name = cut ? (sel.name ?? '').slice(0, -1) : sel.name ?? '';
      code = `${base}.getByRole(${jsString(sel.role ?? '')}, { name: ${jsString(name)}${cut ? '' : ', exact: true'} })`;
      break;
    }
    case 'testid':
      code =
        sel.attribute === 'data-testid'
          ? `${base}.getByTestId(${jsString(sel.value ?? '')})`
          : `${base}.locator(${jsString(sel.css ?? '')})`;
      break;
    case 'label':
      code = `${base}.getByLabel(${jsString(sel.value ?? '')}, { exact: true })`;
      break;
    case 'text':
      code = `${base}.getByText(${jsString(sel.value ?? '')}, { exact: true })`;
      break;
    case 'xpath':
      code = `${base}.locator(${jsString(`xpath=${sel.xpath ?? ''}`)})`;
      break;
    default:
      // `id` and `css`. Playwright's CSS looks inside open shadow roots, so ` >>> ` is a space.
      code = `${base}.locator(${jsString((sel.css ?? '').replaceAll(' >>> ', ' '))})`;
  }
  if ((sel.matches ?? 1) > 1 && typeof sel.nth === 'number') code += `.nth(${sel.nth})`;
  return code;
}

/**
 * `page`, or the chain of `frameLocator` calls to the frame that holds the target.
 * @param {PatternStep} step
 * @returns {string}
 */
function baseCode(step) {
  let base = 'page';
  for (const hop of step.frame ?? []) {
    const pick = hop.selectors.find((s) => ['testid', 'id', 'css', 'xpath'].includes(s.kind));
    if (!pick) {
      base += `.frameLocator('iframe')`;
      continue;
    }
    const text =
      pick.kind === 'xpath'
        ? `xpath=${pick.xpath ?? ''}`
        : (pick.css ?? '').replaceAll(' >>> ', ' ');
    base += `.frameLocator(${jsString(text)})`;
    if ((pick.matches ?? 1) > 1 && typeof pick.nth === 'number') base += `.nth(${pick.nth})`;
  }
  return base;
}

/**
 * A regular expression literal for the page a step opens (`after.urlPattern`).
 * @param {string} urlPattern
 * @returns {string}
 */
function urlRegexCode(urlPattern) {
  return `/${new RegExp(urlPatternSource(urlPattern)).source}/`;
}

/**
 * A self-contained `@playwright/test` file that does what the Pattern says. Values hidden when
 * recording come from environment variables (`SHUTTLE_<FIELD>`); the test fails with a plain
 * message when one is missing.
 * @param {Pattern} pattern
 * @returns {string}
 */
export function toPlaywright(pattern) {
  const used = new Set();
  /** @type {string[]} */
  const header = [
    `// Shuttle replay: ${oneLine(pattern.title)}`,
    ...(pattern.goal ? [`// Goal: ${oneLine(pattern.goal)}`] : []),
    ...(pattern.report?.type === 'bug'
      ? [
          '// Bug report: these steps show how to make the bug happen. They check the recorded pages, not the fix.',
          ...(pattern.report.expected ? [`// What the author expected: ${oneLine(pattern.report.expected)}`] : []),
          ...(pattern.report.actual ? [`// What happened instead: ${oneLine(pattern.report.actual)}`] : []),
        ]
      : []),
    ...(pattern.video?.link ? [`// Source: ${oneLine(pattern.video.link)}`] : []),
    `// Recorded with Shuttle ${oneLine(pattern.recordedWith.version)} on ${oneLine(pattern.createdAt.slice(0, 10))}.`,
    '// Generated by Shuttle; review before running against real data.',
    '//',
    '// Run it with: npx playwright test',
    '// Values that were hidden when recording are read from environment variables (SHUTTLE_...).',
    '// Ask the user for each one. Never write it into this file.',
    '',
    "import { expect, test } from '@playwright/test';",
    '',
    '/** @param {string} name A variable the user must set. */',
    'function ask(name) {',
    '  const value = process.env[name];',
    "  if (!value) throw new Error(`Set ${name} first. Ask the user for the value.`);",
    '  return value;',
    '}',
    '',
  ];
  const vp = pattern.viewport;
  /** @type {string[]} */
  const body = [];
  body.push(`test.use({ viewport: { width: ${vp.width}, height: ${vp.height} } });`, '');
  body.push(`test(${jsString(pattern.title)}, async ({ page }) => {`);
  if (pattern.startUrl !== '') {
    if (hasHidden(pattern.startUrl)) {
      const name = envName('start address', used, 0);
      body.push(`  // The start address had hidden parts. Ask the user for the full address (${name}).`);
      body.push(`  await page.goto(ask(${jsString(name)}));`);
    } else {
      body.push(`  await page.goto(${jsString(pattern.startUrl)});`);
    }
  }
  for (const step of pattern.steps) {
    body.push('');
    body.push(`  // Step ${step.index}: ${oneLine(step.instruction)}`);
    body.push(...stepCode(step, pattern, used));
    if (step.after && step.after.urlPattern !== '') {
      body.push(`  await expect(page).toHaveURL(${urlRegexCode(step.after.urlPattern)});`);
    }
  }
  body.push('});', '');
  return `${header.join('\n')}\n${body.join('\n')}`;
}

/**
 * @param {PatternStep} step
 * @param {Pattern} pattern
 * @param {Set<string>} used
 * @returns {string[]}
 */
function stepCode(step, pattern, used) {
  /** @type {string[]} */
  const out = [];
  if (step.action === 'navigate') {
    if (hasHidden(step.page.url) || step.page.url === '') {
      const name = envName(`address step ${step.index}`, used, step.index);
      out.push(`  // This address had hidden parts. Ask the user for the full address (${name}).`);
      out.push(`  await page.goto(ask(${jsString(name)}));`);
    } else {
      if (/\*/.test(step.page.urlPattern)) out.push('  // Part of this address differs between accounts. Change it if needed.');
      out.push(`  await page.goto(${jsString(step.page.url)});`);
    }
    return out;
  }
  const base = baseCode(step);
  const sels = step.target?.selectors ?? [];
  const first = sels[0];
  const locator = first ? locatorCode(base, first) : null;
  /** The text a field is filled with: an environment variable when it was hidden. */
  const valueCode = () => {
    if (!step.redacted) return step.value === null ? "''" : jsString(step.value);
    const field = pattern.hiddenValues.find((h) => h.step === step.index)?.field ?? step.target?.name ?? '';
    const name = envName(field, used, step.index);
    out.push(`  // Hidden when recorded${step.redactedKind ? ` (${oneLine(step.redactedKind)})` : ''}. Ask the user for it and set ${name}.`);
    return `ask(${jsString(name)})`;
  };
  // The value comes first, so a hidden one is named above the ways to find the field.
  const value = locator && (step.action === 'type' || step.action === 'select') ? valueCode() : "''";
  if (first) out.push(...fallbackComments(base, sels.slice(1)));
  switch (step.action) {
    case 'click':
      out.push(locator ? `  await ${locator}.click();` : "  // No element was recorded for this click. Do it by hand.");
      break;
    case 'type': {
      if (!locator) {
        out.push('  // No element was recorded for this step. Do it by hand.');
        break;
      }
      out.push(`  await ${locator}.fill(${value});`);
      if (step.key) out.push(`  await ${locator}.press(${jsString(step.key)});`);
      break;
    }
    case 'select': {
      if (!locator) {
        out.push('  // No element was recorded for this step. Do it by hand.');
        break;
      }
      out.push(`  await ${locator}.selectOption({ label: ${value} });`);
      break;
    }
    case 'check':
      out.push(locator ? `  await ${locator}.check();` : '  // No element was recorded for this step. Do it by hand.');
      break;
    case 'uncheck':
      out.push(locator ? `  await ${locator}.uncheck();` : '  // No element was recorded for this step. Do it by hand.');
      break;
    case 'press':
      out.push(
        locator
          ? `  await ${locator}.press(${jsString(step.key ?? '')});`
          : `  await page.keyboard.press(${jsString(step.key ?? '')});`,
      );
      break;
    default:
      out.push('  // This kind of step is not known to this version of Shuttle. Do it by hand.');
  }
  return out;
}

/**
 * The other ways to find an element, as comments under the step.
 * @param {string} base
 * @param {Selector[]} rest
 * @returns {string[]}
 */
function fallbackComments(base, rest) {
  if (rest.length === 0) return [];
  return [
    '  // Other ways to find it, if the first one stops working:',
    ...rest.map((sel) => `  //   ${oneLine(locatorCode(base, sel))}`),
  ];
}

// ---------------------------------------------------------------------------------------------
// Chrome DevTools Recorder
// ---------------------------------------------------------------------------------------------

/**
 * Text inside an `aria/` selector: a backslash, bracket or quote would end the name or the role.
 * @param {string} s
 * @returns {string}
 */
const ariaText = (s) => s.replace(/[\\[\]"]/g, '\\$&');

/**
 * One selector in the Recorder's text forms (`aria/`, `xpath/`, `text/`, or CSS). A CSS path that
 * crosses shadow roots becomes a list, one CSS selector per root.
 * @param {Selector} sel
 * @returns {string[]|null}
 */
function recorderSelector(sel) {
  switch (sel.kind) {
    case 'role':
      return [`aria/${ariaText(sel.name ?? '')}[role="${ariaText(sel.role ?? '')}"]`];
    case 'label':
      return [`aria/${ariaText(sel.value ?? '')}`];
    case 'text':
      return [`text/${sel.value ?? ''}`];
    case 'xpath':
      return [`xpath/${sel.xpath ?? ''}`];
    default:
      return sel.css ? sel.css.split(' >>> ') : null;
  }
}

/**
 * The selector lists of a step: the unique ones, in rank order (all of them when none is unique).
 * @param {Selector[]} sels
 * @returns {string[][]}
 */
function recorderSelectors(sels) {
  const unique = sels.filter((s) => (s.matches ?? 1) === 1);
  /** @type {string[][]} */
  const out = [];
  for (const sel of unique.length > 0 ? unique : sels) {
    const r = recorderSelector(sel);
    if (r) out.push(r);
  }
  return out;
}

/**
 * Where the frame is among its parent's frames: read from the recorded frame element when the
 * Pattern says so (`iframe[2]`, a `nth`), else the first.
 * @param {{ selectors: Selector[] }} hop
 * @returns {number}
 */
function frameIndex(hop) {
  for (const sel of hop.selectors) {
    if (sel.kind === 'xpath') {
      const m = /(?:iframe|frame)\[(\d+)\]$/.exec(sel.xpath ?? '');
      if (m) return Number(m[1]) - 1;
    }
    if (typeof sel.nth === 'number' && (sel.matches ?? 1) > 1) return sel.nth;
  }
  return 0;
}

/**
 * A Chrome DevTools Recorder file (the `@puppeteer/replay` schema): `{ title, steps }`. Hidden
 * values are a placeholder that names what to ask for, never the value.
 * @param {Pattern} pattern
 * @returns {string} JSON text, 2-space indent, one newline at the end.
 */
export function toRecorderJson(pattern) {
  /** @type {Record<string, unknown>[]} */
  const steps = [];
  const vp = pattern.viewport;
  steps.push({
    type: 'setViewport',
    width: vp.width,
    height: vp.height,
    deviceScaleFactor: vp.devicePixelRatio,
    isMobile: false,
    hasTouch: false,
    isLandscape: vp.width > vp.height,
  });
  if (pattern.startUrl !== '' && !hasHidden(pattern.startUrl)) {
    steps.push({ type: 'navigate', url: pattern.startUrl });
  }
  for (const step of pattern.steps) {
    const target = { target: 'main', ...(step.frame ? { frame: step.frame.map(frameIndex) } : {}) };
    const sels = step.target?.selectors ?? [];
    const selectors = recorderSelectors(sels);
    const box = step.target?.bbox;
    const asserted =
      step.after && !hasHidden(step.after.url)
        ? { assertedEvents: [{ type: 'navigation', url: step.after.url, title: step.after.title }] }
        : {};
    /** @param {string} type @param {string} [key] */
    const keyStep = (type, key = step.key ?? '') => ({ type, target: 'main', key });
    const placeholder = () => `<ask the user: ${oneLine(step.redactedKind ?? 'private value')}>`;
    switch (step.action) {
      case 'navigate':
        if (!hasHidden(step.page.url) && step.page.url !== '') {
          steps.push({ type: 'navigate', url: step.page.url, ...asserted });
        }
        break;
      case 'click':
      case 'check':
      case 'uncheck':
        if (selectors.length > 0) {
          steps.push({
            type: 'click',
            ...target,
            selectors,
            offsetX: Math.round((box?.width ?? 2) / 2),
            offsetY: Math.round((box?.height ?? 2) / 2),
            ...asserted,
          });
        }
        break;
      case 'type':
      case 'select':
        if (selectors.length > 0) {
          if (step.action === 'type') {
            steps.push({
              type: 'click',
              ...target,
              selectors,
              offsetX: Math.round((box?.width ?? 2) / 2),
              offsetY: Math.round((box?.height ?? 2) / 2),
            });
          }
          steps.push({
            type: 'change',
            ...target,
            selectors,
            value: step.redacted || step.value === null ? (step.redacted ? placeholder() : '') : step.value,
          });
          if (step.key) steps.push({ ...keyStep('keyDown'), ...asserted }, keyStep('keyUp'));
        }
        break;
      case 'press':
        if (step.key) steps.push({ ...keyStep('keyDown'), ...asserted }, keyStep('keyUp'));
        break;
      default:
    }
  }
  return `${JSON.stringify({ title: pattern.title, steps }, null, 2)}\n`;
}
