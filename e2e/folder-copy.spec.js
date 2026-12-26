// @ts-check
/**
 * "Also save a copy to a folder" (contracts 8.5), as a person uses it: turn it on in the settings,
 * record, find the copy in the folder, edit, and look again. A folder in the origin private
 * file system stands in for the picked one (e2e/copy/src/ui/e2e-folder.js).
 *
 * With SHUTTLE_SHOTS_DIR set, it also writes screenshots of the three pages there.
 */

import path from 'node:path';
import { startFakeServer } from './fake-server.mjs';
import { expect, test } from './fixtures.js';
import { ask, openSender, tabIdOf, tabOptions, waitForRec } from './recorder-driver.js';
import { TRANSCRIPT_LINES, openReviewScene, seedVideo, segmentsFor, stepsFor, testVideoId, videoRecord } from './review-support.js';
import { delay, pollUntil } from './util.js';

/** @typedef {import('@playwright/test').Page} Page */
/** @typedef {import('@playwright/test').BrowserContext} BrowserContext */

test.use({ extraBrowserArgs: ['--autoplay-policy=no-user-gesture-required'], viewport: { width: 1280, height: 860 } });

const SHOTS = process.env['SHUTTLE_SHOTS_DIR'];

/** @param {Page} page @param {string} name Light and dark. */
async function shoot(page, name) {
  if (!SHOTS) return;
  for (const colorScheme of /** @type {const} */ (['light', 'dark'])) {
    await page.emulateMedia({ colorScheme });
    // The colours fade over.
    await delay(500);
    await page.screenshot({ path: path.join(SHOTS, `${name}-${colorScheme}.png`) });
  }
  await page.emulateMedia({ colorScheme: 'light' });
}

/** Everything in the folder: path → size and, for text files, the text. @param {Page} page @returns {Promise<Record<string, any>>} */
const folder = (page) =>
  page.evaluate(async () => {
    /** @type {Record<string, any>} */
    const out = {};
    const walk = async (/** @type {any} */ dir, /** @type {string} */ at) => {
      for await (const [name, item] of dir.entries()) {
        if (item.kind === 'directory') await walk(item, `${at}${name}/`);
        else {
          const file = await item.getFile();
          out[at + name] = { size: file.size, text: /\.(md|json|vtt)$/.test(name) ? await file.text() : null };
        }
      }
    };
    const base = await (await navigator.storage.getDirectory()).getDirectoryHandle('e2e-folder', { create: true });
    await walk(base, '');
    return out;
  });

/** @param {Page} page @param {boolean} on Chrome forgets the permission (true). */
const denyFolder = (page, on) =>
  page.evaluate(async (deny) => {
    const root = await navigator.storage.getDirectory();
    if (deny) await root.getFileHandle('e2e-folder-denied', { create: true });
    else await root.removeEntry('e2e-folder-denied').catch(() => undefined);
  }, on);

/** @param {BrowserContext} context @param {string} extensionId @returns {Promise<Page>} The settings page, option on. */
async function turnOn(context, extensionId) {
  const options = await context.newPage();
  await options.goto(`chrome-extension://${extensionId}/src/options/options.html`);
  const toggle = options.getByRole('switch', { name: 'Also save a copy to a folder' });
  await expect(toggle).not.toBeChecked();
  await expect(options.getByRole('button', { name: 'Change folder' })).toBeHidden();
  await toggle.click();
  await expect(toggle).toBeChecked();
  await expect(options.getByRole('button', { name: 'Change folder' })).toBeVisible();
  await expect(options.locator('.opt-folder-name')).toHaveText('Videos');
  return options;
}

const badge = (/** @type {Page} */ page, /** @type {RegExp} */ name) => page.getByRole('img', { name });

test('turn it on, record a tab with steps, no server: the copy is there; a rename and a trim update the same folder', async ({ context, extensionId, serviceWorker }) => {
  test.setTimeout(150_000);
  const server = await startFakeServer();
  try {
    const options = await turnOn(context, extensionId);
    await expect(options.getByText('Anything that syncs the folder, such as Google Drive, uploads the copies.', { exact: false })).toBeVisible();
    await options.getByRole('switch', { name: 'Also save a copy to a folder' }).scrollIntoViewIfNeeded();
    await shoot(options, 'options-on');
    await options.close();

    const page = await context.newPage();
    await page.goto(`${server.origin}/pages/login.html`);
    const tabId = await tabIdOf(serviceWorker, `${server.origin}/pages/login.html`);
    const popup = await openSender(context, extensionId, 'popup');
    const { sessionId, videoId } = await ask(popup, 'sw', 'sw/rec-start', { options: tabOptions({ captureSteps: true, tabAudio: false }), tabId, streamId: null });
    await waitForRec(popup, (r) => r?.state === 'recording', 'recording');
    await pollUntil(() => page.frames().some((f) => f.url().includes('src/page/frames/pill.html')), { message: 'the pill frame' });
    await delay(800);
    await page.locator('#note').click();
    await page.keyboard.type('Ship it on Monday');
    await delay(600);
    await page.locator('#password').click();
    await page.keyboard.type('hunter22secret');
    await delay(600);
    await page.locator('#login').click();
    await waitForRec(popup, (r) => (r?.stepCount ?? 0) >= 3, 'three steps');
    expect(await folder(popup)).toEqual({});
    await delay(1500);
    const opened = context.waitForEvent('page', { predicate: (p) => p.url().includes('review.html') });
    await ask(popup, 'offscreen', 'off/command', { sessionId, command: 'stop', reason: 'stopped' });
    const review = await opened;
    await review.setViewportSize({ width: 1280, height: 860 });
    await expect(badge(review, /^Copy saved/)).toBeVisible({ timeout: 30_000 });

    const first = await folder(review);
    const names = Object.keys(first);
    const dir = /** @type {string} */ (names[0]).split('/').slice(0, 2).join('/');
    const now = new Date();
    expect(dir).toMatch(new RegExp(`^Videos/${now.getFullYear()}-\\d\\d-\\d\\d .+`));
    const video = /** @type {string} */ (names.find((n) => /\.(mp4|webm)$/.test(n)));
    expect(names.every((n) => n.startsWith(`${dir}/`) && !n.endsWith('.crswap'))).toBe(true);
    expect(names.map((n) => n.slice(dir.length + 1)).filter((n) => !n.includes('.mp4') && !n.includes('.webm')).sort()).toEqual([
      'pattern.json', 'pattern.md', 'steps/step-01.webp', 'steps/step-02.webp', 'steps/step-03.webp',
    ]);
    const stored = await review.evaluate(async (id) => (await import(chrome.runtime.getURL('src/store/db.js'))).getVideo(id), videoId);
    const finalSize = await review.evaluate(async ({ id, ext }) => (await (await import(chrome.runtime.getURL('src/store/opfs.js'))).getFile(id, `final.${ext}`)).size, { id: videoId, ext: video.split('.').pop() });
    expect(stored.remote).toBeNull();
    expect(first[video].size).toBe(finalSize);
    expect(JSON.stringify(first)).not.toContain('hunter22secret');
    await shoot(review, 'review-saved');

    // Rename: the text follows, the folder and file names stay.
    await review.getByRole('textbox', { name: 'Video title' }).fill('Log in to the shop');
    await review.keyboard.press('Enter');
    await expect.poll(async () => (await folder(review))[`${dir}/pattern.md`]?.text ?? '', { timeout: 15_000 }).toContain('Log in to the shop');
    expect(Object.keys(await folder(review)).sort()).toEqual([...names].sort());

    // Trim the start: the video is replaced, and the file names stay.
    await review.getByRole('slider', { name: 'Start of video' }).focus();
    await review.keyboard.press('Shift+ArrowRight');
    await expect.poll(async () => (await folder(review))[video].size, { timeout: 40_000 }).not.toBe(finalSize);
    await expect(badge(review, /^Copy saved/)).toBeVisible({ timeout: 15_000 });
    expect(Object.keys(await folder(review)).sort()).toEqual([...names].sort());

    // Undo the trim: the copy has the whole video again, and "Save file" offers it.
    const trimmed = (await folder(review))[video].size;
    await review.keyboard.press('Control+z');
    await expect.poll(async () => (await folder(review))[video].size, { timeout: 40_000 }).not.toBe(trimmed);
    await expect(badge(review, /^Copy saved/)).toBeVisible({ timeout: 15_000 });
    const whole = async () => {
      await review.getByRole('button', { name: 'Save file' }).click();
      await expect(review.getByRole('menuitem', { name: /^Video \(\.\w+\)$/ })).toBeEnabled();
      await review.keyboard.press('Escape');
    };
    await whole();

    // Undone while the render of the trim runs, and the page's own request is lost (it was closed): the
    // recording still ends with the whole video.
    await review.getByRole('slider', { name: 'Start of video' }).focus();
    const undone = review.evaluate(async (id) => {
      const db = await import(chrome.runtime.getURL('src/store/db.js'));
      for (let i = 0; i < 4000; i += 1) {
        if ((await db.listJobs(id)).some((/** @type {any} */ x) => x.type === 'render' && x.state === 'running')) {
          await db.updateVideo(id, (/** @type {any} */ r) => ({ ...r, edits: { trimStartMs: 0, trimEndMs: null, cuts: [] }, editsVersion: r.editsVersion + 1 }));
          return (await db.getVideo(id)).finalEditsVersion;
        }
        await new Promise((r) => setTimeout(r, 2));
      }
      return null;
    }, videoId);
    await review.keyboard.press('Shift+ArrowRight');
    expect(await undone).toBe(0);
    await delay(3000);
    await review.reload();
    await expect(badge(review, /^Copy saved/)).toBeVisible({ timeout: 30_000 });
    await whole();
    const end = await review.evaluate(async (id) => (await import(chrome.runtime.getURL('src/store/db.js'))).getVideo(id), videoId);
    expect(end.finalEditsVersion).toBe(0);
  } finally {
    await server.stop();
  }
});

test('an older recording: only on request, with captions; a deleted step and an edited file; deleting it keeps the copy', async ({ context, extensionId }) => {
  test.setTimeout(120_000);
  const { page, video } = await openReviewScene(context, extensionId, { steps: true });
  await (await turnOn(context, extensionId)).close();
  await page.reload();
  await page.waitForSelector('html[data-ready]');
  await delay(1500);
  expect(await folder(page)).toEqual({});

  await page.getByRole('button', { name: 'Save file' }).click();
  await page.getByRole('menuitem', { name: 'Save to your folder' }).click();
  await expect(badge(page, /^Copy saved/)).toBeVisible({ timeout: 20_000 });
  const tree = await folder(page);
  const dir = /** @type {string} */ (Object.keys(tree)[0]).split('/').slice(0, 2).join('/');
  const vtt = /** @type {string} */ (Object.keys(tree).find((n) => n.endsWith('.vtt')));
  const media = /** @type {string} */ (Object.keys(tree).find((n) => /\.(mp4|webm)$/.test(n)));
  expect(vtt.replace('.vtt', '')).toBe(media.replace(/\.\w+$/, ''));
  expect(tree[vtt].text).toContain(TRANSCRIPT_LINES[0]);
  expect(tree[`${dir}/steps/step-05.webp`].size).toBeGreaterThan(500);

  // The owner puts a note of their own in the folder.
  await page.evaluate(async () => {
    const base = await (await (await navigator.storage.getDirectory()).getDirectoryHandle('e2e-folder')).getDirectoryHandle('Videos');
    for await (const d of /** @type {any} */ (base).values()) {
      const w = await (await d.getFileHandle('my notes.md', { create: true })).createWritable();
      await w.write('mine');
      await w.close();
    }
  });
  await page.getByRole('tab', { name: /Steps/ }).click();
  await page.locator('.rv-step').nth(1).getByRole('button', { name: /^More/ }).click();
  await page.getByRole('menuitem', { name: 'Delete step' }).click();
  await expect.poll(async () => (await folder(page))[`${dir}/steps/step-05.webp`].size, { timeout: 20_000 }).toBeLessThan(100);
  const after = await folder(page);
  expect(JSON.parse(after[`${dir}/pattern.json`].text).steps).toHaveLength(4);
  expect(after[`${dir}/my notes.md`].text).toBe('mine');

  // The library shows it, and deleting the recording leaves the folder alone.
  await expect(badge(page, /^Copy saved/)).toBeVisible({ timeout: 15_000 });
  const before = await folder(page);
  await page.goto(`chrome-extension://${extensionId}/src/library/library.html`);
  await expect(badge(page, /^Copy saved/)).toBeVisible();
  await page.getByRole('button', { name: `More actions for ${video['title']}` }).click();
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  await expect(page.getByRole('dialog')).toContainText('The copy in "Videos" stays.');
  await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByText('No videos yet.')).toBeVisible();
  await delay(1000);
  expect(await folder(page)).toEqual(before);
});

test('permission lost: copies wait through a restart of the document, one click saves them all', async ({ context, extensionId, serviceWorker }) => {
  test.setTimeout(120_000);
  const options = await turnOn(context, extensionId);
  await denyFolder(options, true);
  await options.reload();
  await expect(options.getByRole('button', { name: 'Allow saving to Videos' })).toBeVisible();
  await options.getByRole('button', { name: 'Allow saving to Videos' }).scrollIntoViewIfNeeded();
  await shoot(options, 'options-ask');

  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/src/library/library.html`);
  for (const n of [1, 2, 3]) {
    const id = testVideoId(n);
    await seedVideo(page, {
      video: videoRecord({ id, kind: 'steps', source: null, title: `How to ${n}`, durationMs: 0, mimeType: null, finalEditsVersion: -1, createdAt: Date.now() - n * 60_000 }),
      steps: stepsFor(id, 1000).slice(0, 2).map((s) => ({ ...s, id: `${s['id']}${n}` })),
      segments: segmentsFor(id, TRANSCRIPT_LINES, 1000),
      shots: stepsFor(id, 1000).slice(0, 2).map((s) => ({ file: `steps/${s['shotFile']}`, label: 'x', color: '#2563eb' })),
    });
  }
  await ask(page, 'sw', 'sw/kick', { videoId: null });
  await page.reload();
  const allow = page.getByRole('button', { name: 'Allow saving to Videos' });
  await expect(page.getByText('3 copies are waiting.', { exact: false })).toBeVisible({ timeout: 15_000 });
  await expect(badge(page, /^Copy waiting/)).toHaveCount(3);
  await shoot(page, 'library-waiting');
  expect(await folder(page)).toEqual({});

  // The review page of one of them says the same.
  const review = await context.newPage();
  await review.goto(`chrome-extension://${extensionId}/src/review/review.html?id=${testVideoId(1)}`);
  await expect(review.getByRole('button', { name: 'Allow saving to Videos' })).toBeVisible();
  await shoot(review, 'review-waiting');
  await review.close();

  await serviceWorker.evaluate(() => chrome.offscreen.closeDocument());
  await page.reload();
  await expect(allow).toBeVisible();
  await allow.click();
  await expect(badge(page, /^Copy saved/)).toHaveCount(3, { timeout: 20_000 });
  await expect(allow).toBeHidden();
  await shoot(page, 'library-saved');
  expect(Object.keys(await folder(page)).filter((n) => n.endsWith('pattern.md'))).toHaveLength(3);

  // Off: nothing is shown any more, and the files stay.
  await options.reload();
  await options.getByRole('switch', { name: 'Also save a copy to a folder' }).click();
  await expect(options.getByRole('button', { name: 'Change folder' })).toBeHidden();
  await page.reload();
  await expect(page.locator('.lb-card')).toHaveCount(3);
  await expect(badge(page, /^Copy/)).toHaveCount(0);
  expect(Object.keys(await folder(page)).filter((n) => n.endsWith('pattern.md'))).toHaveLength(3);
});

test('kept on this computer, off the server with half a transcript, a bug report without steps: none of them waits', async ({ context, extensionId }) => {
  test.setTimeout(90_000);
  const options = await turnOn(context, extensionId);
  await expect(options.getByText('copies in the old one stay there', { exact: false })).toBeVisible();
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/src/library/library.html`);
  const base = { kind: 'steps', source: null, durationMs: 6000, mimeType: null, finalEditsVersion: -1, keepHere: true };
  const [kept, half, bug] = [testVideoId(1), testVideoId(2), testVideoId(3)];
  const steps = (/** @type {string} */ id) => stepsFor(id, 1000).slice(0, 2).map((s, i) => ({ ...s, id: `s_${id.slice(2, 6)}${i}`, shotFile: null }));
  await seedVideo(page, { video: videoRecord({ ...base, id: kept, title: 'Kept', transcript: { wanted: false, done: 0, total: 0, state: 'none' } }), steps: steps(kept) });
  const done = /** @type {any} */ (segmentsFor(half, TRANSCRIPT_LINES.slice(0, 3), 1000)[0]);
  await seedVideo(page, {
    video: videoRecord({ ...base, id: half, title: 'Half', transcript: { wanted: true, done: 1, total: 2, state: 'running' } }),
    steps: steps(half),
    segments: [done, { ...done, n: 1, startMs: 3000, state: 'pending', result: null }],
  });
  await seedVideo(page, {
    video: videoRecord({ ...base, id: bug, title: 'Bug', bugReport: { on: true, expected: 'It saves.', actual: 'It shows an error.' }, transcript: { wanted: false, done: 0, total: 0, state: 'none' } }),
  });
  await ask(page, 'sw', 'sw/kick', { videoId: null });
  await page.reload();
  await expect(badge(page, /^Copy saved/)).toHaveCount(3, { timeout: 20_000 });
  const tree = await folder(page);
  const text = (/** @type {string} */ end) => tree[/** @type {string} */ (Object.keys(tree).find((n) => n.endsWith(end)))]?.text;
  expect(text('Kept/pattern.md')).toContain('R2 Object Storage');
  expect(Object.keys(tree).some((n) => n.endsWith('Kept.vtt'))).toBe(false);
  expect(text('Half/Half.vtt')).toContain(TRANSCRIPT_LINES[2]);
  expect(text('Bug/pattern.md')).toContain('It shows an error.');
  expect(text('Bug/pattern.json')).toContain('It saves.');
});
