// @ts-check
/**
 * "This recording is a: Guide / Bug report" and "Done when" on the review page, as a person uses
 * them: send the link, choose, type, leave the field, and look at what the server was given. Nothing
 * here asks for the jobs itself. The fake server shows the raw files; the real server code
 * (`server/test/node-host.js`) shows what a visitor sees.
 * SHOTS_DIR=<folder> keeps screenshots of the review page and the share page.
 */

import path from 'node:path';
import { startFakeServer } from './fake-server.mjs';
import { expect, test } from './fixtures.js';
import { configureServer } from './recorder-driver.js';
import { prepareBuild, readVideo, REVIEW_BROWSER_ARGS, seedVideo, stepsFor, testRecording, videoRecord } from './review-support.js';
import { delay, pollUntil } from './util.js';
import { startServer } from './viewer-support.js';

/** @typedef {import('@playwright/test').Page} Page */

test.use({ extraBrowserArgs: REVIEW_BROWSER_ARGS, viewport: { width: 1440, height: 1000 } });

const SHOTS = process.env['SHOTS_DIR'];
/** @param {Page} page @param {string} name @param {boolean} [fullPage] */
const shot = async (page, name, fullPage = true) => {
  if (!SHOTS) return;
  // Colours fade when the scheme changes.
  await delay(500);
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage });
};

/**
 * Seeds one recording, connects the server, opens the review page and clicks Send link.
 * @param {import('@playwright/test').BrowserContext} context @param {string} extensionId
 * @param {{ origin: string, ownerKey: string }} server @param {'steps'|'video'} kind A video has no steps.
 */
async function sent(context, extensionId, server, kind) {
  await prepareBuild();
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/src/library/library.html`);
  await configureServer(page, /** @type {any} */ (server));
  const base = { remote: null, transcript: { wanted: false, done: 0, total: 0, state: 'none' } };
  /** @type {Record<string, any>} */
  let video;
  if (kind === 'steps') {
    video = videoRecord({ ...base, kind: 'steps', source: null, mimeType: null, durationMs: 0, finalEditsVersion: -1 });
    const steps = stepsFor(video['id'], 1000);
    await seedVideo(page, { video, steps, shots: steps.map((s) => ({ file: `steps/${s['shotFile']}`, label: s['instruction'], color: '#2563eb' })) });
  } else {
    const rec = await testRecording(page);
    video = videoRecord({ ...base, mimeType: rec.type, title: 'Export is broken' });
    await seedVideo(page, { video, files: { [`original.${rec.ext}`]: rec.original, [`final.${rec.ext}`]: rec.final } });
  }
  await page.goto(`chrome-extension://${extensionId}/src/review/review.html?id=${video['id']}`);
  await page.waitForSelector('html[data-ready]');
  await page.getByRole('button', { name: 'Send link' }).click();
  await expect(page.locator('.rv-status')).toContainText('Sent', { timeout: 45_000 });
  return { page, id: /** @type {string} */ (video['id']) };
}

/** @param {Page} page @param {string} name */
const kindRadio = (page, name) => page.getByRole('radiogroup', { name: 'This recording is a' }).getByRole('radio', { name });

test('steps: choose Bug report, type, blur: the server gets the texts, hidden; back to Guide takes them off; reload keeps them', async ({ context, extensionId }) => {
  test.setTimeout(150_000);
  const server = await startFakeServer();
  try {
    const { page, id } = await sent(context, extensionId, server, 'steps');
    const files = () => /** @type {Map<string, Buffer>} */ (server.videos.get(id)?.files);
    const text = (/** @type {string} */ name) => files().get(name)?.toString('utf8') ?? '';
    const pattern = () => JSON.parse(text('pattern.json') || 'null');
    /** @param {(p: any) => boolean} ok @param {string} message */
    const until = (ok, message) => pollUntil(async () => (pattern() && ok(pattern()) ? pattern() : null), { timeoutMs: 20_000, message });

    // A word to hide, as the author sets it in Options.
    const options = await context.newPage();
    await options.goto(`chrome-extension://${extensionId}/src/options/options.html`);
    await options.getByRole('textbox', { name: /hide/i }).fill('Zanzibar');
    await options.keyboard.press('Tab');
    await expect(options.locator('[data-live="polite"]')).toHaveText('Saved');
    await page.reload();
    await page.waitForSelector('html[data-ready]');

    const before = { json: '', md: '', ai: '' };
    await until((p) => p.steps.length === 5, 'the guide');
    await pollUntil(async () => text('ai.md') !== '' || null, { message: 'ai.md' });
    Object.assign(before, { json: text('pattern.json'), md: text('pattern.md'), ai: text('ai.md') });
    expect(before.json).not.toContain('"report"');

    // --- keyboard: one tab stop, an arrow chooses ---
    await shot(page, 'review-guide-light');
    await expect(kindRadio(page, 'Guide')).toHaveAttribute('aria-checked', 'true');
    await expect(kindRadio(page, 'Bug report')).toHaveAttribute('tabindex', '-1');
    await expect(page.getByRole('textbox', { name: 'What I expected' })).toBeHidden();
    await kindRadio(page, 'Guide').focus();
    await page.keyboard.press('ArrowRight');
    await expect(kindRadio(page, 'Bug report')).toBeFocused();
    await expect(kindRadio(page, 'Bug report')).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByRole('textbox', { name: 'Done when' })).toBeHidden();
    expect((await until((p) => p.report, 'an empty report')).report).toEqual({ type: 'bug' });

    // --- type, with an email and the hidden word ---
    await page.getByRole('textbox', { name: 'What I expected' }).fill('A mail to jane@acme.com with the file.');
    await expect(page.getByText('This text may have something private in it')).toBeVisible();
    await page.keyboard.press('Tab');
    await page.getByRole('textbox', { name: 'What happened instead' }).pressSequentially('The Zanzibar page is blank.');
    await page.keyboard.press('Tab');
    const bug = await until((p) => p.report?.expected && p.report?.actual, 'both texts');
    expect(bug.expectedResult).toBe('');
    await pollUntil(async () => text('ai.md').includes('What happened instead:') || null, { message: 'ai.md of the report' });
    for (const name of ['pattern.json', 'pattern.md', 'ai.md']) {
      expect(text(name), name).not.toMatch(/jane@acme|Zanzibar/i);
      expect(text(name), name).toContain('hidden');
    }
    expect(text('ai.md')).toMatch(/^# Bug report: /);
    await shot(page, 'review-bug-light');
    await page.emulateMedia({ colorScheme: 'dark' });
    await shot(page, 'review-bug-dark');
    await page.emulateMedia({ colorScheme: 'light' });

    // --- reload keeps what was typed ---
    await page.reload();
    await page.waitForSelector('html[data-ready]');
    await expect(kindRadio(page, 'Bug report')).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByRole('textbox', { name: 'What I expected' })).toHaveValue('A mail to jane@acme.com with the file.');

    // --- back to Guide: nothing of it is left on the server, all of it on this computer ---
    await kindRadio(page, 'Guide').click();
    await until((p) => !p.report, 'the guide again');
    await pollUntil(async () => text('ai.md') === before.ai || null, { message: 'the ai.md from before' });
    expect(text('pattern.json')).toBe(before.json);
    expect(text('pattern.md')).toBe(before.md);
    expect((await readVideo(page, id))?.['bugReport']).toEqual({ on: false, expected: 'A mail to jane@acme.com with the file.', actual: 'The Zanzibar page is blank.' });
    await kindRadio(page, 'Bug report').click();
    await expect(page.getByRole('textbox', { name: 'What happened instead' })).toHaveValue('The Zanzibar page is blank.');
  } finally {
    await server.stop();
  }
});

test('"Done when": automatic until edited, follows the steps, edited text is sent, and back', async ({ context, extensionId }) => {
  test.setTimeout(120_000);
  const server = await startFakeServer();
  try {
    const { page, id } = await sent(context, extensionId, server, 'steps');
    const result = () => {
      const file = server.videos.get(id)?.files.get('pattern.json');
      return file ? JSON.parse(file.toString('utf8')).expectedResult : null;
    };
    const until = (/** @type {(s: string) => boolean} */ ok, /** @type {string} */ message) =>
      pollUntil(async () => { const r = result(); return typeof r === 'string' && ok(r) ? r : null; }, { timeoutMs: 20_000, message });
    const field = page.getByRole('textbox', { name: 'Done when' });
    const back = page.getByRole('button', { name: 'Use automatic text' });
    await until((r) => r.startsWith('After step 5'), 'the automatic text');
    await expect(field).toHaveValue(/^After step 5, the "Create bucket/);
    await expect(back).toBeHidden();

    // Looking at it (focus, leave) edits nothing.
    await field.focus();
    await field.press('Enter');
    expect((await readVideo(page, id))?.['doneWhen']).toBeUndefined();

    // It follows the steps.
    await page.getByRole('button', { name: 'More actions for step 5' }).click();
    await page.getByRole('menuitem', { name: 'Delete step' }).click();
    await expect(field).toHaveValue(/^After step 4/);
    await until((r) => r.startsWith('After step 4'), 'the new automatic text');

    // Typed: sent, kept by a reload, and it does not follow the steps any more.
    await field.fill('The bucket is listed for bob@acme.com.');
    await field.press('Enter');
    expect(await until((r) => r.startsWith('The bucket is listed'), 'the typed text')).not.toContain('bob@');
    await page.reload();
    await page.waitForSelector('html[data-ready]');
    await expect(field).toHaveValue('The bucket is listed for bob@acme.com.');
    await shot(page, 'review-done-when-light');

    await back.click();
    await expect(field).toHaveValue(/^After step 4/);
    await expect(back).toBeHidden();
    await until((r) => r.startsWith('After step 4'), 'automatic again');

    // Emptying the field does the same.
    await field.fill('Mine');
    await field.press('Tab');
    await until((r) => r === 'Mine', 'typed again');
    await field.fill('');
    await page.keyboard.press('Tab');
    await expect(field).toHaveValue(/^After step 4/);
    await until((r) => r.startsWith('After step 4'), 'automatic after emptying');
  } finally {
    await server.stop();
  }
});

test('a video without steps: the report reaches the link, a stricter hide setting reaches it too, Guide removes it', async ({ context, extensionId }) => {
  test.setTimeout(180_000);
  const server = await startServer();
  try {
    const { page, id } = await sent(context, extensionId, server, 'video');
    const link = /** @type {string} */ ((await readVideo(page, id))?.['remote'].link);
    const get = async (/** @type {string} */ name) => {
      const r = await fetch(`${link}${name}`);
      return r.ok ? r.text() : '';
    };
    await page.getByRole('tab', { name: /Steps/ }).click();
    await expect(page.getByRole('textbox', { name: 'Done when' })).toBeHidden();
    expect(await get('/pattern.json')).toBe('');

    await kindRadio(page, 'Bug report').click();
    await page.getByRole('textbox', { name: 'What I expected' }).fill('The file downloads.\nIt has <b>all</b> rows.');
    await page.getByRole('textbox', { name: 'What happened instead' }).fill('Pelican shows a blank page.');
    await page.keyboard.press('Tab');
    const ai = await pollUntil(async () => { const t = await get('/ai.md'); return t.includes('Pelican') ? t : null; }, { timeoutMs: 30_000, message: 'ai.md on the link' });
    expect(ai).toContain('No steps were recorded.');
    await expect(page.getByRole('button', { name: 'Copy for AI' })).not.toHaveAttribute('aria-disabled', 'true');
    await shot(page, 'review-bug-no-steps-light');

    // What a visitor sees.
    const visitor = await context.newPage();
    await visitor.goto(link);
    await expect(visitor.getByRole('heading', { name: 'Bug report' })).toBeVisible();
    await expect(visitor.getByText('It has <b>all</b> rows.')).toBeVisible();
    await expect(visitor.getByRole('tab', { name: /Steps/ })).toHaveCount(0);
    await shot(visitor, 'share-video-no-steps-light');
    await visitor.emulateMedia({ colorScheme: 'dark' });
    await shot(visitor, 'share-video-no-steps-dark');

    // A word hidden later: the text on the server is made again.
    const options = await context.newPage();
    await options.goto(`chrome-extension://${extensionId}/src/options/options.html`);
    await options.getByRole('textbox', { name: /hide/i }).fill('Pelican');
    await options.keyboard.press('Tab');
    await pollUntil(async () => { const [a, b, c] = await Promise.all(['/ai.md', '/pattern.json', '/pattern.md'].map(get)); return a && b && c && !/Pelican/.test(a + b + c) ? true : null; }, { timeoutMs: 30_000, message: 'the word hidden on the link' });

    // Back to Guide: the files go, the video stays.
    await page.bringToFront();
    await kindRadio(page, 'Guide').click();
    await pollUntil(async () => { const all = await Promise.all(['/pattern.json', '/pattern.md'].map(get)); return all.every((t) => t === '') || null; }, { timeoutMs: 30_000, message: 'the report gone' });
    await pollUntil(async () => !(await get('/ai.md')).includes('Bug report') || null, { message: 'ai.md without the report' });
    expect(await get('')).not.toContain('v-report');
  } finally {
    await server.stop();
  }
});

test('the share page of a bug report with steps, and of a steps capture whose steps were all deleted', async ({ context, extensionId }) => {
  test.setTimeout(150_000);
  const server = await startServer();
  try {
    const { page, id } = await sent(context, extensionId, server, 'steps');
    const link = /** @type {string} */ ((await readVideo(page, id))?.['remote'].link);
    const html = async () => (await fetch(link)).text();
    await kindRadio(page, 'Bug report').click();
    await page.getByRole('textbox', { name: 'What I expected' }).fill('The bucket is made and opens.');
    await page.getByRole('textbox', { name: 'What happened instead' }).fill('The Create button does nothing.\nThe console shows a 403.');
    await page.keyboard.press('Tab');
    await pollUntil(async () => (await html()).includes('a 403') || null, { timeoutMs: 30_000, message: 'the report on the page' });
    const visitor = await context.newPage();
    await visitor.goto(link);
    await expect(visitor.getByRole('heading', { name: 'Bug report' })).toBeVisible();
    await shot(visitor, 'share-steps-light');
    await visitor.emulateMedia({ colorScheme: 'dark' });
    await shot(visitor, 'share-steps-dark');
    await visitor.setViewportSize({ width: 703, height: 1017 });
    await visitor.emulateMedia({ media: 'print', colorScheme: 'dark' });
    const report = await visitor.locator('.v-report').boundingBox();
    const summary = await visitor.locator('.v-summary').boundingBox();
    expect(report && summary && report.y + report.height <= summary.y).toBe(true);
    await shot(visitor, 'share-steps-print', false);
    await visitor.setViewportSize({ width: 390, height: 800 });
    await visitor.emulateMedia({ media: 'screen', colorScheme: 'light' });
    await shot(visitor, 'share-steps-phone', false);

    // Every step deleted: the report alone keeps the link working.
    await page.bringToFront();
    for (let n = 5; n > 0; n -= 1) {
      await page.getByRole('button', { name: `More actions for step ${n}` }).click();
      await page.getByRole('menuitem', { name: 'Delete step' }).click();
      await expect(page.getByRole('button', { name: `More actions for step ${n}` })).toHaveCount(0);
    }
    const bare = await pollUntil(async () => { const t = await html(); return t.includes('a 403') && !t.includes('panel-steps') ? t : null; }, { timeoutMs: 30_000, message: 'the page without steps' });
    expect(bare).not.toContain('no steps yet');
    await expect(page.locator('.rv-status')).toContainText('Sent');
    await visitor.reload();
    await shot(visitor, 'share-no-steps-phone', false);
    // As a guide it has nothing to show, as before.
    await kindRadio(page, 'Guide').click();
    await pollUntil(async () => !(await html()).includes('a 403') || null, { timeoutMs: 30_000, message: 'the report gone' });
    await expect(page.locator('.rv-status')).not.toContainText('Sent');
  } finally {
    await server.stop();
  }
});

/** Closes a tab the way a person does (pagehide runs, nothing waits). @param {Page} page */
async function closeTab(page) {
  const gone = page.waitForEvent('close');
  await page.evaluate(() => void chrome.tabs.getCurrent().then((t) => chrome.tabs.remove(/** @type {number} */ (t?.id)))).catch(() => undefined);
  await gone;
}

for (const how of ['typed text', 'back to Guide']) {
  test(`the tab is closed at once: ${how} reaches the server with nothing else done`, async ({ context, extensionId }) => {
    test.setTimeout(120_000);
    const server = await startFakeServer();
    try {
      const { page, id } = await sent(context, extensionId, server, 'steps');
      const ai = () => server.videos.get(id)?.files.get('ai.md')?.toString('utf8') ?? '';
      // Another tab, so that the browser stays open; it asks for nothing.
      const other = await context.newPage();
      await other.goto('about:blank');
      await page.bringToFront();
      await kindRadio(page, 'Bug report').click();
      await pollUntil(async () => ai().startsWith('# Bug report') || null, { timeoutMs: 20_000, message: 'the report' });
      if (how === 'typed text') await page.getByRole('textbox', { name: 'What I expected' }).pressSequentially('Closed at once.');
      else await kindRadio(page, 'Guide').click();
      await closeTab(page);
      await pollUntil(async () => (how === 'typed text' ? ai().includes('Closed at once.') : ai().startsWith('# Pattern')) || null, { timeoutMs: 20_000, message: how });
    } finally {
      await server.stop();
    }
  });
}

test('a change whose request was lost goes out when the library opens, but not for a recording without a link', async ({ context, extensionId }) => {
  test.setTimeout(120_000);
  const server = await startFakeServer();
  try {
    const { page, id } = await sent(context, extensionId, server, 'steps');
    const local = videoRecord({ id: 'v_0002AAAAAAAAAAAAAAAAAA', kind: 'steps', source: null, mimeType: null, durationMs: 0, finalEditsVersion: -1, patternVersion: 3, keepHere: true });
    await seedVideo(page, { video: local, steps: stepsFor(local['id'], 1000).map((s) => ({ ...s, id: `${s['id']}k` })) });
    // Stored, with nobody asked to send it.
    await page.evaluate(async (videoId) => {
      const db = await import(chrome.runtime.getURL('src/store/db.js'));
      await db.updateVideo(videoId, (/** @type {any} */ r) => ({ ...r, patternVersion: r.patternVersion + 1, bugReport: { on: true, expected: 'Found later.', actual: '' } }));
    }, id);
    await page.goto(`chrome-extension://${extensionId}/src/library/library.html`);
    await pollUntil(async () => server.videos.get(id)?.files.get('ai.md')?.toString('utf8').includes('Found later.') || null, { timeoutMs: 20_000, message: 'the text' });
    await delay(1000);
    expect([...server.videos.keys()]).toEqual([id]);
    expect((await readVideo(page, local['id']))?.['remote']).toBeNull();
  } finally {
    await server.stop();
  }
});

test('two tabs: each saves only the field that was changed there', async ({ context, extensionId }) => {
  test.setTimeout(120_000);
  const server = await startFakeServer();
  try {
    const { page, id } = await sent(context, extensionId, server, 'steps');
    await kindRadio(page, 'Bug report').click();
    await expect.poll(async () => (await readVideo(page, id))?.['bugReport']?.on).toBe(true);
    const second = await context.newPage();
    await second.goto(page.url());
    await second.waitForSelector('html[data-ready]');
    const expected = page.getByRole('textbox', { name: 'What I expected' });
    await expect(expected).toHaveAttribute('aria-describedby', /rv-report-hint/);
    await expected.fill('From tab one');
    await expected.press('Tab');
    await expect.poll(async () => (await readVideo(page, id))?.['bugReport'].expected).toBe('From tab one');
    await second.getByRole('textbox', { name: 'What happened instead' }).fill('From tab two');
    await second.keyboard.press('Tab');
    await expect.poll(async () => (await readVideo(page, id))?.['bugReport']).toEqual({ on: true, expected: 'From tab one', actual: 'From tab two' });
  } finally {
    await server.stop();
  }
});
