// @ts-check
/**
 * S-10 (transcript: seek, search, copy, edited times), S-14 (edit steps), S-15 AC3 (Copy for AI)
 * and S-07 AC2 (Pattern folder) on the review page.
 */

import { expect, test } from './fixtures.js';
import { REVIEW_BROWSER_ARGS, installFakeBackground, openReviewScene } from './review-support.js';

test.use({ extraBrowserArgs: REVIEW_BROWSER_ARGS, viewport: { width: 1440, height: 900 } });

/** @param {import('@playwright/test').BrowserContext} context */
async function spyClipboard(context) {
  await context.addInitScript(() => {
    /** @type {any} */ (window).clips = [];
    Object.defineProperty(navigator.clipboard, 'writeText', {
      value: async (/** @type {string} */ text) => void (/** @type {any} */ (window).clips.push(text)),
    });
  });
}

/** @param {import('@playwright/test').Page} page @param {string} id */
async function stepsInDb(page, id) {
  return page.evaluate(async (videoId) => {
    const { openDb } = await import(chrome.runtime.getURL('src/store/db.js'));
    const db = await openDb();
    /** @type {any[]} */
    const all = await new Promise((r) => { const q = db.transaction('steps').objectStore('steps').getAll(); q.onsuccess = () => r(q.result); });
    return all.filter((s) => s.videoId === videoId).sort((a, b) => a.order - b.order);
  }, id);
}

test('transcript: click to seek, search, copy, edited times (S-10)', async ({ context, extensionId, serviceWorker }) => {
  await spyClipboard(context);
  await installFakeBackground(serviceWorker);
  const { page } = await openReviewScene(context, extensionId, { server: true });
  await expect(page.getByRole('tab', { name: 'Transcript' })).toHaveAttribute('aria-selected', 'true');
  const line = page.getByRole('button', { name: /^0:03\s*Give it a name/ });
  await line.click();
  await expect.poll(() => page.evaluate(() => /** @type {HTMLVideoElement} */ (document.querySelector('video')).currentTime)).toBeCloseTo(3, 0);
  await expect(line).toBeFocused();
  await expect(line).toHaveAttribute('aria-current', 'true');

  await page.locator('body').click({ position: { x: 5, y: 880 } });
  await page.keyboard.press('/');
  const search = page.getByRole('searchbox', { name: 'Search transcript' });
  await expect(search).toBeFocused();
  await search.fill('bucket');
  await expect(page.locator('.rv-lines mark')).toHaveCount(3);
  await expect(page.locator('.rv-search-count')).toHaveText('1 of 3');
  await search.press('Enter');
  await expect(page.locator('.rv-search-count')).toHaveText('2 of 3');
  await search.press('Shift+Enter');
  await expect(page.locator('.rv-search-count')).toHaveText('1 of 3');
  await search.fill('zzz');
  await expect(page.getByText('No matches for "zzz".')).toBeVisible();
  await search.fill('');

  await page.getByRole('button', { name: 'Copy', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Transcript copied' })).toBeVisible();
  const copied = await page.evaluate(() => /** @type {any} */ (window).clips.at(-1));
  expect(copied.split('\n')[0]).toBe('[0:00] So today I am going to show you how to make a bucket.');

  // Trim the first second: its line goes and the rest move 1 s earlier.
  await page.getByRole('slider', { name: 'Start of video' }).focus();
  await page.keyboard.press('Shift+ArrowRight');
  await expect(page.getByRole('button', { name: /So today/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^0:00\s*First, open the R2 page/ })).toBeVisible();

  // Captions follow the edited time.
  const cc = page.getByRole('button', { name: 'Captions' });
  await expect(cc).toHaveAttribute('aria-pressed', 'false');
  await page.locator('body').click({ position: { x: 5, y: 880 } });
  await page.keyboard.press('c');
  await expect(cc).toHaveAttribute('aria-pressed', 'true');
});

test('steps: edit, reorder, delete and undo, hide more, Copy for AI, Save Pattern (S-14, S-15)', async ({ context, extensionId, serviceWorker }) => {
  test.setTimeout(90_000);
  await spyClipboard(context);
  await installFakeBackground(serviceWorker);
  const { page, video } = await openReviewScene(context, extensionId, { server: true, steps: true });
  await page.getByRole('tab', { name: /Steps/ }).click();
  await expect(page.getByText('Pattern: step-by-step guide · 5 steps · starts at dash.cloudflare.com')).toBeVisible();
  await expect(page.getByRole('listitem')).toHaveCount(5);

  // AC1: edit the instruction of step 3.
  await page.getByRole('button', { name: /^Step 3: / }).click();
  const field = page.getByRole('textbox', { name: 'Instruction' });
  await field.fill('Type a name for the bucket, for example team-videos.');
  await field.press('Tab');
  await expect.poll(async () => (await stepsInDb(page, video.id))[2]?.instruction).toBe('Type a name for the bucket, for example team-videos.');
  expect((await stepsInDb(page, video.id))[2]?.edited).toBe(true);
  // Emptied: the automatic text comes back.
  await field.fill('');
  await field.press('Tab');
  await expect(page.locator('[data-live="polite"]')).toHaveText("Instruction can't be empty, so it was put back");

  // AC2: Alt+↑ on step 5.
  const ids = (await stepsInDb(page, video.id)).map((s) => s.id);
  await page.getByRole('button', { name: /^Step 5: / }).focus();
  await page.keyboard.press('Alt+ArrowUp');
  await expect(page.locator('[data-live="polite"]')).toHaveText('Step 5 moved to position 4');
  await expect(page.getByRole('button', { name: /^Step 4: Click the "Create" button/ })).toBeFocused();
  await expect.poll(async () => (await stepsInDb(page, video.id)).map((s) => s.id)).toEqual([ids[0], ids[1], ids[2], ids[4], ids[3]]);
  expect((await stepsInDb(page, video.id)).map((s) => s.order)).toEqual([1, 2, 3, 4, 5]);

  // AC3: delete step 2, then undo.
  await page.getByRole('button', { name: 'More actions for step 2' }).click();
  await page.getByRole('menuitem', { name: 'Delete step' }).click();
  await expect(page.locator('.rv-step-undo')).toHaveText(/Step 2 deleted\./);
  await expect(page.getByRole('listitem').filter({ has: page.locator('.rv-step-toggle') })).toHaveCount(4);
  await page.getByRole('button', { name: 'Undo', exact: true }).last().click();
  await expect(page.getByRole('button', { name: /^Step 2: Click the "Create bucket" button/ })).toBeVisible();
  await expect.poll(async () => (await stepsInDb(page, video.id)).filter((s) => !s.deleted).map((s) => s.id)).toEqual([ids[0], ids[1], ids[2], ids[4], ids[3]]);

  // AC4: hide an area of step 1's screenshot.
  const shot = (await stepsInDb(page, video.id))[0]?.shotFile;
  const pixels = async () => page.evaluate(async ({ id, name }) => {
    const opfs = await import(chrome.runtime.getURL('src/store/opfs.js'));
    const file = await opfs.getFile(id, `steps/${name}`);
    const bmp = await createImageBitmap(file);
    const c = new OffscreenCanvas(bmp.width, bmp.height);
    const g = /** @type {OffscreenCanvasRenderingContext2D} */ (c.getContext('2d'));
    g.drawImage(bmp, 0, 0);
    /** @param {number} x @param {number} y */
    const at = (x, y) => Array.from(g.getImageData(x, y, 1, 1).data.slice(0, 3));
    // centre (inside the area), and two flat places outside it
    return { inside: g.getImageData(660, 420, 120, 60).data.reduce((a, b) => a + b, 0), out1: at(100, 400), out2: at(1300, 820) };
  }, { id: video.id, name: shot });
  const before = await pixels();
  await page.getByRole('button', { name: 'More actions for step 1' }).click();
  await page.getByRole('menuitem', { name: 'Hide more of the screenshot' }).click();
  const dialog = page.getByRole('dialog', { name: 'Hide part of the screenshot' });
  await dialog.getByRole('button', { name: 'Add area' }).click();
  await expect(dialog.getByText('Area 1')).toBeVisible();
  await dialog.getByRole('button', { name: 'Hide these areas' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Areas hidden' })).toBeVisible();
  const after = await pixels();
  expect(after.inside).not.toBe(before.inside);
  for (const k of /** @type {const} */ (['out1', 'out2'])) {
    after[k].forEach((v, i) => expect(Math.abs(v - (before[k][i] ?? 0))).toBeLessThanOrEqual(2));
  }

  // S-15 AC3: Copy for AI.
  await page.getByRole('button', { name: 'Copy for AI' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Copied for AI: 5 steps and the transcript. Paste it into your AI.' })).toBeVisible();
  const text = await page.evaluate(() => /** @type {any} */ (window).clips.at(-1));
  expect(text.startsWith('# Pattern:')).toBe(true);
  expect(text).toContain('Start at:');
  expect(text.match(/^### Step \d+:/gm)?.length).toBe(5);

  // S-07 AC2: Save Pattern.
  await page.evaluate(() => {
    /** @type {any} */ (window).requested = [];
    const original = chrome.downloads.download.bind(chrome.downloads);
    /** @type {any} */ (chrome.downloads).download = (/** @type {any} */ o) => {
      /** @type {any} */ (window).requested.push(o.filename);
      return original(o);
    };
  });
  await page.getByRole('button', { name: 'Save Pattern' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Pattern saved to Downloads/Shuttle/Create an R2 bucket' })).toBeVisible({ timeout: 15_000 });
  expect(await page.evaluate(() => /** @type {any} */ (window).requested)).toEqual([
    'Shuttle/Create an R2 bucket/pattern.md',
    'Shuttle/Create an R2 bucket/pattern.json',
    'Shuttle/Create an R2 bucket/steps/step-01.webp',
    'Shuttle/Create an R2 bucket/steps/step-02.webp',
    'Shuttle/Create an R2 bucket/steps/step-03.webp',
    'Shuttle/Create an R2 bucket/steps/step-04.webp',
    'Shuttle/Create an R2 bucket/steps/step-05.webp',
  ]);
  const kicks = await serviceWorker.evaluate(() => /** @type {any} */ (globalThis).reviewMessages.filter((/** @type {any} */ m) => m.type === 'sw/kick').length);
  expect(kicks).toBeGreaterThan(0);
});

test('the Steps tab counts what the Pattern counts: steps in a trimmed part are listed as cut, not counted', async ({ context, extensionId, serviceWorker }) => {
  await installFakeBackground(serviceWorker);
  // Steps at 0.5, 1.5, 2.5, 3.5 and 4.5 s; the video is trimmed to end at 3 s.
  const { page } = await openReviewScene(context, extensionId, { steps: true, video: { edits: { trimStartMs: 0, trimEndMs: 3000, cuts: [] } } });
  const tab = page.getByRole('tab', { name: /Steps/ });
  await expect(tab).toHaveText(/Steps\s*3/);
  await tab.click();
  await expect(page.getByText('Pattern: step-by-step guide · 3 steps · starts at dash.cloudflare.com')).toBeVisible();
  // All five stay in the list; the two in the trimmed part say so.
  await expect(page.getByRole('listitem')).toHaveCount(5);
  await expect(page.locator('.n-badge-warn', { hasText: 'cut' })).toHaveCount(2);
});

test('narrated steps: a Transcript tab beside the steps, lines show times and do not seek (no video)', async ({ context, extensionId, serviceWorker }) => {
  await installFakeBackground(serviceWorker);
  const { page } = await openReviewScene(context, extensionId, {
    steps: true,
    video: { kind: 'steps', source: null, mimeType: null, finalEditsVersion: -1 },
  });
  await expect(page.locator('video')).toHaveCount(0);
  const transcript = page.getByRole('tab', { name: 'Transcript' });
  await expect(transcript).toBeVisible();
  await expect(page.getByRole('tab', { name: /^Steps/ })).toHaveAttribute('aria-selected', 'true');
  await transcript.click();
  const line = page.locator('.rv-tline-static', { hasText: 'Give it a name' });
  await expect(line).toBeVisible();
  await expect(line.locator('.n-tline-time')).toHaveText('0:03');
  // A line is text, not a button that seeks.
  await expect(page.getByRole('button', { name: /^0:03\s*Give it a name/ })).toHaveCount(0);
  // Search and copy still work.
  const search = page.getByRole('searchbox', { name: 'Search transcript' });
  await search.fill('bucket');
  await expect(page.locator('.rv-lines mark')).toHaveCount(3);
});

test('a typed note and section heading are saved while typing, and when the page goes away', async ({ context, extensionId, serviceWorker }) => {
  await installFakeBackground(serviceWorker);
  const { page, video } = await openReviewScene(context, extensionId, { server: true, steps: true });
  await page.getByRole('tab', { name: /Steps/ }).click();
  await page.getByRole('button', { name: /^Step 2: / }).click();

  // A pause in typing saves the note; the field keeps its focus and its text.
  const note = page.getByRole('textbox', { name: 'Note' });
  await note.fill('Wait for the page to load');
  await expect.poll(async () => (await stepsInDb(page, video.id))[1]?.note, { timeout: 3000 }).toBe('Wait for the page to load');
  await expect(note).toBeFocused();

  // The tab closes right after typing: pagehide saves what is typed.
  await note.fill('Wait for the page to load, then click Next');
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  await expect.poll(async () => (await stepsInDb(page, video.id))[1]?.note, { timeout: 600 }).toBe('Wait for the page to load, then click Next');

  // The same for a section heading (a trailing space is not eaten while typing).
  await page.getByRole('button', { name: 'Add section above' }).click();
  const heading = page.getByRole('textbox', { name: /^Section heading above step 2/ });
  await heading.pressSequentially('Sign in ');
  await expect.poll(async () => (await stepsInDb(page, video.id))[1]?.section, { timeout: 3000 }).toBe('Sign in');
  await expect(heading).toHaveValue('Sign in ');
});
