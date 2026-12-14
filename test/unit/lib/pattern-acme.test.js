// @ts-check
/**
 * The Pattern text of the evaluator's "Acme Admin" flow (design/eval): sign in, Billing, the card
 * form, API keys, Connect. The steps are stored step records as the offscreen step store keeps
 * them (no `after`, a `navigate` row after the click that caused it, the dashboard address with
 * hidden query values). Every rule below once failed on this flow.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderAiText } from '../../../src/lib/ai-text.js';
import { renderPatternMarkdown } from '../../../src/lib/pattern-md.js';
import { buildPattern, patternSteps, validatePattern } from '../../../src/lib/pattern.js';

const O = 'http://127.0.0.1:8798';
const LINK = 'http://127.0.0.1:8799/v/svUidpT3SrRSv8UBcvAATA';
const LOGIN = { url: `${O}/login.html`, title: 'Sign in · Acme Admin' };
const DASH = { url: `${O}/dashboard.html?email=[hidden]&pw=[hidden]`, urlPattern: `${O}/dashboard.html?email=*&pw=*`, title: 'Dashboard · Acme Admin' };
/** The dashboard reached through an address with a hidden part (a sign-in link with a token). */
const DASH_TOKEN = { url: `${O}/welcome/[hidden]`, urlPattern: `${O}/welcome/*`, title: 'Dashboard · Acme Admin' };
const BILLING = { url: `${O}/billing.html`, title: 'Billing · Acme Admin' };
const KEYS = { url: `${O}/keys.html`, title: 'API keys · Acme Admin' };

let n = 0;
/**
 * @param {string} action
 * @param {{ url: string, title: string, urlPattern?: string }} page
 * @param {number} ms
 * @param {Record<string, any>} [more]
 * @returns {Record<string, any>}
 */
function rec(action, page, ms, more = {}) {
  n += 1;
  return {
    id: `s_acme${n}`,
    videoId: 'v_acme',
    order: n,
    action,
    timestampMs: ms,
    videoMs: null,
    page,
    frame: null,
    target: null,
    value: null,
    key: null,
    redacted: false,
    redactedKind: null,
    after: null,
    instruction: '',
    edited: false,
    viewport: { width: 1280, height: 720, devicePixelRatio: 1 },
    shotFile: `s_acme${n}.webp`,
    deleted: false,
    ...more,
  };
}

/**
 * @param {string} role
 * @param {string} name
 * @param {string} css
 * @returns {Record<string, any>}
 */
function target(role, name, css) {
  return {
    role,
    name,
    tag: role === 'textbox' ? 'input' : role === 'link' ? 'a' : role === 'checkbox' ? 'input' : 'button',
    text: null,
    label: null,
    placeholder: null,
    inputType: null,
    selectors: [{ kind: 'css', css, matches: 1 }],
    bbox: { x: 100, y: 100, width: 200, height: 30 },
    inShadowDom: false,
  };
}

/** The recorded Acme flow, as the step store keeps it. @returns {Record<string, any>[]} */
function acmeSteps() {
  n = 0;
  return [
    rec('type', LOGIN, 4000, { target: target('textbox', 'Work email', '#email'), redacted: true, redactedKind: 'email' }),
    rec('type', LOGIN, 4400, { target: target('textbox', 'Password', '#pw'), redacted: true, redactedKind: 'password' }),
    rec('click', LOGIN, 5000, { target: target('button', 'Sign in', 'button') }),
    rec('navigate', DASH, 6200),
    rec('click', DASH, 6600, { target: target('link', 'Billing', 'a:nth-of-type(2)') }),
    // (No navigate row: the page script missed it. The next step is on the new page.)
    rec('type', BILLING, 7200, { target: target('textbox', 'Name on card', '#name'), value: 'Dana Whitfield' }),
    rec('type', BILLING, 7800, { target: target('textbox', 'Card number', '#num'), redacted: true, redactedKind: 'card' }),
    rec('type', BILLING, 8100, { target: target('textbox', 'Expiry', '#exp'), value: '12/29' }),
    rec('check', BILLING, 8500, { target: target('checkbox', 'Make this my default card', '#def') }),
    rec('click', BILLING, 9000, { target: target('button', 'Save card', '#save') }),
    rec('click', BILLING, 10_000, { target: target('link', 'API keys', 'a:nth-of-type(3)') }),
    rec('navigate', KEYS, 11_300, { shotFile: null }),
    rec('type', KEYS, 12_000, { target: target('textbox', 'Northwind Pay key', '#k'), redacted: true, redactedKind: 'secret' }),
    rec('type', KEYS, 12_400, { target: target('textbox', 'Label', '#label'), value: 'Production', key: 'Enter' }),
    rec('click', KEYS, 12_800, { target: target('button', 'Connect', '#connect') }),
  ];
}

const VIDEO = { id: 'v_acme', kind: /** @type {'video'} */ ('video'), durationMs: 20_000, edits: { trimStartMs: 0, trimEndMs: null, cuts: [] }, viewport: { width: 1280, height: 720, devicePixelRatio: 1 } };

/** @param {Record<string, any>[]} steps @param {Partial<Parameters<typeof buildPattern>[0]>} [more] */
const build = (steps, more = {}) =>
  buildPattern({ video: VIDEO, steps, title: 'Sign in · Acme Admin', createdAt: '2026-12-14T00:46:00.000Z', appVersion: '0.1.0', browser: 'Chrome 140', link: LINK, durationMs: 20_000, ...more });

/** @param {import('../../../src/lib/pattern.js').Pattern} p @param {boolean} [locked] */
const ai = (p, locked = false) =>
  renderAiText(p, { title: p.title, createdAt: p.createdAt, durationMs: 20_000, transcript: null, link: LINK, filesBase: LINK, viewport: p.viewport, locked });

/** @param {string} text @returns {Map<number, string>} Step number to its block. */
function blocks(text) {
  const map = new Map();
  for (const part of text.split(/^### Step /m).slice(1)) map.set(Number(part.split(':')[0]), part);
  return map;
}

test('2a: "Then" names the page a click opened, and is left out when nothing was seen to follow', () => {
  const p = build(acmeSteps());
  const text = ai(p);
  assert.ok(!text.includes('nothing visible changes'));
  const then = [...blocks(text)].map(([i, b]) => [i, /^- Then: (.*)$/m.exec(b)?.[1] ?? null]);
  assert.deepEqual(then, [
    [1, null],
    [2, null],
    [3, `the "Dashboard · Acme Admin" page opens (${O}/dashboard.html)`],
    [4, `the "Billing · Acme Admin" page opens (${O}/billing.html)`],
    [5, null],
    [6, null],
    [7, null],
    [8, null],
    [9, null],
    [10, `the "API keys · Acme Admin" page opens (${O}/keys.html)`],
    [11, null],
    [12, null],
    [13, null],
  ]);
  // pattern.json says the same.
  assert.equal(p.steps[2]?.after?.title, 'Dashboard · Acme Admin');
  assert.equal(p.steps[3]?.after?.url, `${O}/billing.html`);
  assert.equal(p.steps[0]?.after, null);
  assert.equal(p.steps[8]?.after, null, 'Save card stays on the page');
  // pattern.md, for people.
  assert.ok(renderPatternMarkdown(p).includes(`Page: ${O}/dashboard.html\nThen: the "Billing · Acme Admin" page opens.`));
});

test('2a: rule 4 does not tell the agent to stop when a step has no "Then"', () => {
  const text = ai(build(acmeSteps()));
  const rule = /^4\. .*$/m.exec(text)?.[0] ?? '';
  assert.match(rule, /When a step has "Then"/);
  assert.match(rule, /A step without "Then" has no recorded result to check: do it and go on\./);
  assert.ok(!rule.includes('After each step, check "Then"'));
});

test('2b: a navigation a click caused is part of that click, not a step of its own', () => {
  const steps = acmeSteps();
  const p = build(steps);
  assert.equal(p.steps.length, 13);
  assert.ok(!p.steps.some((s) => s.action === 'navigate'));
  for (const [i, s] of p.steps.entries()) {
    if (i > 0 && s.action === 'navigate') assert.notEqual(p.steps[i - 1]?.action, 'click');
  }
  assert.deepEqual(p.steps.map((s) => s.index), Array.from({ length: 13 }, (_, i) => i + 1));
  assert.deepEqual(validatePattern(p), { ok: true });
  // The list that names the pictures is the same list (step 11 is "API keys", picture 11 is its own).
  const listed = patternSteps(VIDEO, steps);
  assert.deepEqual(listed.map((s) => s['id']), p.steps.map((s) => s.id));
  assert.equal(p.steps[10]?.instruction, 'Type the secret value in the "Northwind Pay key" field.');
  assert.equal(p.steps[10]?.screenshot, 'steps/step-11.webp');
});

test('2b: the stored step records are not changed', () => {
  const steps = acmeSteps();
  const before = structuredClone(steps);
  build(steps);
  patternSteps(VIDEO, steps);
  assert.deepEqual(steps, before);
});

test('2b: never "Go to" an address with hidden parts; a typed navigation there names the page and asks for the address', () => {
  const steps = acmeSteps();
  // The user typed the dashboard address after a pause (not caused by the click).
  const nav = steps[3];
  assert.ok(nav);
  nav['timestampMs'] = 30_000;
  for (const s of steps.slice(4)) s['timestampMs'] += 30_000;
  nav['page'] = DASH_TOKEN;
  const p = build(steps);
  const text = ai(p);
  assert.ok(!/Go to [^\n]*\*/.test(text));
  assert.ok(!/Go to [^\n]*\[hidden\]/.test(text));
  const step = p.steps.find((s) => s.action === 'navigate');
  assert.equal(step?.instruction, 'Open the "Dashboard · Acme Admin" page.');
  const block = blocks(text).get(step?.index ?? 0) ?? '';
  assert.match(block, /^- Address: ASK THE USER for the full address \(the parts shown as \* were hidden\), or open the page from the site's own menu$/m);
  assert.ok(text.includes(`- You will need the full address of the "Dashboard · Acme Admin" page for step ${step?.index}. Ask the user for it when you get there, or open the page from the site's own menu.`));
  // The click before it did not open it: no "Then" that names it.
  assert.ok(!/- Then:/.test(blocks(text).get((step?.index ?? 0) - 1) ?? ''));
  // A plain address is still "Go to".
  const plain = build([rec('navigate', LOGIN, 1000), ...acmeSteps()]);
  assert.equal(plain.steps[0]?.instruction, `Go to ${O}/login.html.`);
});

test('2b: an old stored instruction ("Go to …*") is written again, an edited one is kept', () => {
  const steps = acmeSteps();
  const nav = steps[3];
  assert.ok(nav);
  nav['timestampMs'] = 30_000;
  nav['page'] = DASH_TOKEN;
  nav['instruction'] = `Go to ${O}/welcome/*.`;
  const p = build(steps);
  assert.equal(p.steps[3]?.instruction, 'Open the "Dashboard · Acme Admin" page.');
  nav['edited'] = true;
  nav['instruction'] = 'Open your dashboard.';
  assert.equal(build(steps).steps[3]?.instruction, 'Open your dashboard.');
});

test('2d: "Done when" is the end state, not the last step again', () => {
  const p = build(acmeSteps());
  assert.equal(p.expectedResult, `After step 13, the "API keys · Acme Admin" page (${O}/keys.html) is open and shows no error.`);
  const text = ai(p);
  const done = /^Done when: (.*)$/m.exec(text)?.[1] ?? '';
  assert.ok(!done.includes('Connect'));
  assert.ok(!/last step is done/i.test(done));
  // Ending on a click that opens a page: that page.
  const steps = acmeSteps().slice(0, 12);
  assert.equal(build(steps).expectedResult, `The "API keys · Acme Admin" page opens (${O}/keys.html).`);
});

test('2c: the goal and the title of the Pattern follow the video (pattern.json, pattern.md, ai.md)', () => {
  const p = build(acmeSteps(), { title: 'Connect Northwind Pay to Acme', goal: 'Connect the Northwind Pay key for production billing.' });
  assert.equal(p.title, 'Connect Northwind Pay to Acme');
  assert.equal(p.goal, 'Connect the Northwind Pay key for production billing.');
  assert.ok(renderPatternMarkdown(p).startsWith('# Connect Northwind Pay to Acme\n'));
  assert.ok(renderPatternMarkdown(p).includes('**Goal:** Connect the Northwind Pay key for production billing.'));
  const text = ai(p);
  assert.ok(text.startsWith('# Pattern: Connect Northwind Pay to Acme\n'));
  assert.ok(text.includes('\nGoal: Connect the Northwind Pay key for production billing.\n'));
  // No goal: the title.
  assert.equal(build(acmeSteps(), { title: 'Renamed' }).goal, 'Renamed');
  assert.equal(build(acmeSteps(), { title: 'Renamed', goal: '   ' }).goal, 'Renamed');
});

test('2e: Copy for AI on a password link names no file an agent cannot open, and says the pictures are for the user', () => {
  const p = build(acmeSteps());
  const open = ai(p);
  assert.ok(open.includes(`Machine-readable steps: ${LINK}/pattern.json`));
  assert.ok(open.includes(`- Screenshot: ${LINK}/steps/step-01.webp`));
  const locked = ai(p, true);
  assert.ok(!locked.includes('pattern.json'));
  assert.ok(!locked.includes('.webp'));
  assert.ok(!locked.includes('- Screenshot:'));
  assert.ok(!locked.includes(`${LINK}/`), 'no address under the link');
  assert.ok(locked.includes(`Video: ${LINK} (needs a password; it is for the user to watch)`));
  assert.ok(locked.includes('Each step has a screenshot on the video page, which needs the password: they are for the user to look at. Everything you need to do the steps is in this text.'));
  // Everything to do the steps is still inline.
  assert.ok(locked.includes('- Selectors: css=#connect'));
  assert.ok(locked.includes(`- Page: ${O}/keys.html ("API keys · Acme Admin")`));
  assert.equal((locked.match(/^### Step /gm) ?? []).length, 13);
});

test('a hidden card value in a field that is not the card number is not called "the card number"', () => {
  const steps = acmeSteps();
  const exp = steps[7];
  assert.ok(exp);
  exp['value'] = null;
  exp['redacted'] = true;
  exp['redactedKind'] = 'card';
  const p = build(steps);
  const text = ai(p);
  assert.equal(p.steps[6]?.instruction, 'Type the card details in the "Expiry" field.');
  assert.equal(p.steps[5]?.instruction, 'Type the card number in the "Card number" field.');
  assert.ok(text.includes('- You will need the card details for step 7 ("Expiry"). Ask the user for it when you get there.'));
  assert.ok((blocks(text).get(7) ?? '').includes('- Value: ASK THE USER (hidden: card details)'));
  assert.ok(!/card number[^\n]*Expiry/.test(text));
});

test('2a: with no navigation recorded (the next click came before the page settled), a button click or Enter still names the page the next step is on; a box or plain typing never does', () => {
  // The dashboard's navigation row is missing (Billing was clicked within 1.5 s of the load).
  const steps = acmeSteps().filter((s) => !(s['action'] === 'navigate' && s['page'].title === DASH.title));
  const p = build(steps);
  assert.equal(p.steps.find((s) => s.target?.name === 'Sign in')?.after?.title, 'Dashboard · Acme Admin');
  // A box checked on one page and the next step on another: not said to have opened it.
  const box = acmeSteps().filter((s) => !['Save card', 'API keys'].includes(s['target']?.name) && !(s['action'] === 'navigate' && s['page'].url === KEYS.url));
  const q = build(box);
  const check = q.steps.find((s) => s.action === 'check');
  assert.equal(check?.after, null);
  assert.ok(!/- Then:/.test(blocks(ai(q)).get(check?.index ?? 0) ?? ''));
  // Typing without Enter, then a step elsewhere: no "Then".
  assert.equal(q.steps.find((s) => s.target?.name === 'Expiry')?.after, null);
});

test('2e: a step without a picture says "No picture" in the Pattern and the AI text', () => {
  const steps = acmeSteps();
  const click = steps[4];
  assert.equal(click?.['action'], 'click');
  click['shotFile'] = null;
  const p = build(steps);
  const missing = p.steps.filter((s) => s.screenshot === null);
  assert.ok(missing.length > 0 && missing.length < p.steps.length);
  const md = renderPatternMarkdown(p);
  for (const step of missing) {
    const block = md.split(/^## /m).find((b) => b.startsWith(`${step.index}. `)) ?? '';
    assert.match(block, /^No picture\.$/m);
  }
  const text = blocks(ai(p));
  for (const step of p.steps) {
    const line = /^- Screenshot: (.*)$/m.exec(text.get(step.index) ?? '')?.[1];
    assert.equal(line === 'No picture', step.screenshot === null, `step ${step.index}`);
  }
});
