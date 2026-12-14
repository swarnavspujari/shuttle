// @ts-check
/**
 * UX item 6: step cards (the whole instruction, a big picture, click or Enter to enlarge), the
 * library (a steps-only card shows its first step picture, focus after Delete, "Copy for AI") and
 * the poster frame (from about 1 s in, not the first frame).
 */

import { expect, test } from './fixtures.js';
import {
  REVIEW_BROWSER_ARGS, installFakeBackground, openReviewScene, prepareBuild, seedVideo, stepsFor, testVideoId, videoRecord,
} from './review-support.js';

test.use({ extraBrowserArgs: REVIEW_BROWSER_ARGS, viewport: { width: 1440, height: 900 } });

const LONG =
  'Click the "Create bucket" button at the top right of the storage overview page, then wait for the form that asks for the bucket name to open.';

/** @param {import('@playwright/test').BrowserContext} context */
async function spyClipboard(context) {
  await context.addInitScript(() => {
    /** @type {any} */ (window).clips = [];
    Object.defineProperty(navigator.clipboard, 'writeText', {
      value: async (/** @type {string} */ text) => void (/** @type {any} */ (window).clips.push(text)),
    });
  });
}

/** @param {import('@playwright/test').Page} page @returns {Promise<string|undefined>} */
const lastClip = (page) => page.evaluate(() => /** @type {any} */ (window).clips.at(-1));

test('steps tab: the whole instruction, a big picture, click or Enter enlarges it (UX 6)', async ({ context, extensionId, serviceWorker }) => {
  test.setTimeout(90_000);
  await installFakeBackground(serviceWorker);
  const { page, video } = await openReviewScene(context, extensionId, { server: true, steps: true });
  // Step 2 gets a long instruction.
  await page.evaluate(async ({ id, text }) => {
    const { openDb } = await import(chrome.runtime.getURL('src/store/db.js'));
    const db = await openDb();
    await new Promise((resolve) => {
      const tx = db.transaction('steps', 'readwrite');
      const store = tx.objectStore('steps');
      const all = store.getAll();
      all.onsuccess = () => {
        const step = all.result.filter((/** @type {any} */ s) => s.videoId === id).sort((/** @type {any} */ a, /** @type {any} */ b) => a.order - b.order)[1];
        store.put({ ...step, instruction: text, edited: true });
      };
      tx.oncomplete = resolve;
    });
  }, { id: video.id, text: LONG });
  await page.reload();
  await page.waitForSelector('html[data-ready]');
  await page.getByRole('tab', { name: /Steps/ }).click();

  // The whole instruction shows: nothing cut to two lines.
  const title = page.locator('.rv-step-title').nth(1);
  await expect(title).toHaveText(LONG);
  expect(await title.evaluate((el) => getComputedStyle(el).webkitLineClamp)).toBe('none');
  expect(await title.evaluate((el) => el.scrollHeight <= el.clientHeight + 1)).toBe(true);

  // The picture is much bigger than the old 120 x 68 thumbnail.
  const pic = page.getByRole('button', { name: 'Enlarge the screenshot for step 2' });
  await expect(pic).toBeVisible();
  const box = await pic.boundingBox();
  if (!box) throw new Error('no box');
  expect(box.width).toBeGreaterThanOrEqual(240);
  expect(box.height).toBeGreaterThanOrEqual(130);

  // Enter opens it large; Escape closes it and focus comes back.
  await pic.focus();
  await page.keyboard.press('Enter');
  const lightbox = page.getByRole('dialog', { name: 'Step 2' });
  await expect(lightbox).toBeVisible();
  await expect(lightbox).toContainText(LONG);
  const big = await lightbox.locator('img').boundingBox();
  if (!big) throw new Error('no picture');
  expect(big.width).toBeGreaterThanOrEqual(600);
  expect(await lightbox.locator('img').evaluate((img) => /** @type {HTMLImageElement} */ (img).naturalWidth)).toBeGreaterThan(0);
  await page.keyboard.press('Escape');
  await expect(lightbox).toBeHidden();
  await expect(pic).toBeFocused();

  // A click opens it too, and so does the Close button close it.
  await pic.click();
  await expect(lightbox).toBeVisible();
  await lightbox.getByRole('button', { name: 'Close' }).click();
  await expect(lightbox).toBeHidden();
  await expect(pic).toBeFocused();
});

/**
 * Opens the library with `n` local videos (no server) whose ids and titles are known.
 * @param {import('@playwright/test').BrowserContext} context
 * @param {string} extensionId
 * @param {string[]} titles Newest first.
 */
async function openPlainLibrary(context, extensionId, titles) {
  await prepareBuild();
  const page = await context.newPage();
  page.on('pageerror', (e) => console.log('pageerror', e.message));
  await page.goto(`chrome-extension://${extensionId}/src/library/library.html`);
  const now = Date.now();
  for (const [i, title] of titles.entries()) {
    await seedVideo(page, { video: videoRecord({ id: testVideoId(20 + i), title, createdAt: now - i * 3600_000, durationMs: 5000 }) });
  }
  await page.reload();
  await page.waitForSelector('html[data-ready]');
  return page;
}

/** @param {import('@playwright/test').Page} page @param {string} title */
async function deleteFromMenu(page, title) {
  await page.getByRole('button', { name: `More actions for ${title}` }).click();
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  const dialog = page.getByRole('dialog', { name: `Delete "${title}"?` });
  await dialog.getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByRole('status').filter({ hasText: `Deleted "${title}"` })).toBeVisible();
}

test('library: after Delete, focus goes to the next card, the previous one, then the empty state (UX 6)', async ({ context, extensionId, serviceWorker }) => {
  test.setTimeout(90_000);
  await installFakeBackground(serviceWorker);
  const page = await openPlainLibrary(context, extensionId, ['Alpha', 'Bravo', 'Charlie']);
  const cards = page.getByRole('list', { name: 'Videos' }).getByRole('listitem');
  await expect(cards).toHaveCount(3);

  await deleteFromMenu(page, 'Alpha');
  await expect(cards).toHaveCount(2);
  await expect(page.getByRole('link', { name: 'Bravo' })).toBeFocused();

  // The last card goes: the one before it gets focus.
  await deleteFromMenu(page, 'Charlie');
  await expect(cards).toHaveCount(1);
  await expect(page.getByRole('link', { name: 'Bravo' })).toBeFocused();

  // The only card goes: focus lands on the empty state, which a screen reader then reads.
  await deleteFromMenu(page, 'Bravo');
  await expect(cards).toHaveCount(0);
  const empty = page.getByRole('heading', { name: 'No videos yet.' });
  await expect(empty).toBeVisible();
  await expect(empty).toBeFocused();
});

test('library: a steps-only card shows its first step picture (UX 6)', async ({ context, extensionId }) => {
  await prepareBuild();
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/src/library/library.html`);
  const c = videoRecord({ id: testVideoId(30), kind: 'steps', source: null, title: 'Steps on dash.cloudflare.com', durationMs: 0, mimeType: null, finalEditsVersion: -1 });
  const steps = stepsFor(c.id, 1000).slice(0, 3);
  const colors = ['#f97316', '#2563eb', '#16a34a'];
  // No poster.webp: the first step's picture has to stand in for it.
  await seedVideo(page, { video: c, steps, shots: steps.map((s, i) => ({ file: `steps/${s['shotFile']}`, label: String(s['instruction']), color: colors[i] ?? '#000000' })) });
  await page.reload();
  await page.waitForSelector('html[data-ready]');
  const card = page.getByRole('listitem').filter({ hasText: 'Steps on dash.cloudflare.com' });
  const img = card.locator('.lb-thumb img');
  await expect(img).toBeVisible();
  await expect(card.locator('.lb-thumb-empty')).toHaveCount(0);
  // The orange of step 1's button, not the blue of step 2's.
  const rgb = await img.evaluate(async (el) => {
    const image = /** @type {HTMLImageElement} */ (el);
    await image.decode();
    const c2 = new OffscreenCanvas(image.naturalWidth, image.naturalHeight);
    const g = /** @type {OffscreenCanvasRenderingContext2D} */ (c2.getContext('2d'));
    g.drawImage(image, 0, 0);
    const k = image.naturalWidth / 1440;
    return Array.from(g.getImageData(Math.round(320 * k), Math.round(660 * k), 1, 1).data.slice(0, 3));
  });
  expect(rgb[0]).toBeGreaterThan(200);
  expect(rgb[2]).toBeLessThan(90);
});

test('library: the card menu has Copy for AI, with the same text as the review page (UX 6)', async ({ context, extensionId, serviceWorker }) => {
  test.setTimeout(90_000);
  await spyClipboard(context);
  await installFakeBackground(serviceWorker);
  const { page: review, video } = await openReviewScene(context, extensionId, { server: true, steps: true });
  await review.getByRole('tab', { name: /Steps/ }).click();
  await review.getByRole('button', { name: 'Copy for AI' }).click();
  await expect(review.getByRole('status').filter({ hasText: 'Copied for AI: 5 steps and the transcript. Paste it into your AI.' })).toBeVisible();
  const fromReview = await lastClip(review);
  expect(fromReview).toContain('# Pattern:');

  const library = await context.newPage();
  await library.goto(`chrome-extension://${extensionId}/src/library/library.html`);
  await library.waitForSelector('html[data-ready]');
  await library.getByRole('button', { name: `More actions for ${video['title']}` }).click();
  await library.getByRole('menuitem', { name: 'Copy for AI' }).click();
  await expect(library.getByRole('status').filter({ hasText: 'Copied for AI: 5 steps and the transcript. Paste it into your AI.' })).toBeVisible();
  expect(await lastClip(library)).toBe(fromReview);
});

test('poster: the frame from about 1 s in, not the first one (UX 6)', async ({ context, extensionId }) => {
  test.setTimeout(90_000);
  await prepareBuild();
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/src/library/library.html`);
  // A recording whose picture only changes now and then, as a recorded tab does: red at 0 s,
  // green just after 1 s, blue after 2 s.
  const rec = await page.evaluate(async () => {
    const type = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'].find((t) => MediaRecorder.isTypeSupported(t)) ?? 'video/webm';
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 180;
    const g = /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d'));
    const paint = (/** @type {string} */ color) => {
      g.fillStyle = color;
      g.fillRect(0, 0, 320, 180);
    };
    paint('rgb(230,30,30)');
    const stream = canvas.captureStream();
    const recorder = new MediaRecorder(stream, { mimeType: type });
    /** @type {Blob[]} */
    const chunks = [];
    recorder.ondataavailable = (e) => chunks.push(e.data);
    recorder.start();
    const sleep = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));
    await sleep(1050);
    paint('rgb(30,200,30)');
    await sleep(1150);
    paint('rgb(30,60,230)');
    await sleep(900);
    const stopped = new Promise((r) => (recorder.onstop = r));
    recorder.stop();
    await stopped;
    const bytes = new Uint8Array(await new Blob(chunks).arrayBuffer());
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return { base64: btoa(binary) };
  });
  const video = videoRecord({ id: testVideoId(40), mimeType: 'video/webm', finalEditsVersion: -1, durationMs: 3100 });
  await seedVideo(page, { video, files: { 'original.webm': rec.base64 } });
  const rgb = await page.evaluate(async (id) => {
    const { makePoster } = await import(chrome.runtime.getURL('src/offscreen/prepare.js'));
    const blob = await makePoster(id);
    if (!blob) throw new Error('no poster');
    const bmp = await createImageBitmap(blob);
    const c = new OffscreenCanvas(bmp.width, bmp.height);
    const g = /** @type {OffscreenCanvasRenderingContext2D} */ (c.getContext('2d'));
    g.drawImage(bmp, 0, 0);
    return Array.from(g.getImageData(Math.floor(bmp.width / 2), Math.floor(bmp.height / 2), 1, 1).data.slice(0, 3));
  }, video.id);
  // Green: the picture shown from just after 1 s. Not the red of the first frame.
  expect(rgb[1]).toBeGreaterThan(150);
  expect(rgb[0]).toBeLessThan(100);
});
