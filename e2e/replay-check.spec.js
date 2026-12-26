// @ts-check
/**
 * Replay tools of the review page (docs/product/pattern-format.md 6): "Check steps" and the
 * Playwright / Chrome Recorder exports.
 *
 * One real steps capture on the fixture page replay.html (a click, a typed name, a typed password
 * that is hidden, and a click), then, on the review page of that capture:
 *  - Check steps on the same page: every step is found, and the check changed nothing in the page;
 *  - Check steps on a redesigned copy of the page (the same address): the name field is missing,
 *    the doubled button is reported with the way that still works;
 *  - Check steps on another page: "page-mismatch";
 *  - the exported Playwright test, run against the fixture page, passes;
 *  - the Pattern bytes are the same before and after all of it.
 */

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { startFakeServer } from './fake-server.mjs';
import { expect, test } from './fixtures.js';
import { ask, openSender, tabIdOf, waitForRec } from './recorder-driver.js';
import { prepareBuild } from './review-support.js';
import { delay, pollUntil } from './util.js';

/** @typedef {import('@playwright/test').Page} Page */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DRIFT_HTML = path.join(HERE, 'fixtures', 'pages', 'replay-drift.html');

/** @type {import('./fake-server.mjs').FakeServer} */
let server;
test.beforeEach(async () => {
  server = await startFakeServer();
});
test.afterEach(async () => {
  await server.stop();
});

/**
 * Records a steps-only capture of replay.html with a person's clicks and typing.
 * @param {import('@playwright/test').BrowserContext} context
 * @param {string} extensionId
 * @param {import('@playwright/test').Worker} serviceWorker
 * @returns {Promise<{ videoId: string, url: string, steps: Record<string, any>[] }>}
 */
async function recordFixture(context, extensionId, serviceWorker) {
  const page = await context.newPage();
  await page.setViewportSize({ width: 1280, height: 720 });
  const url = `${server.origin}/pages/replay.html`;
  await page.goto(url);
  const tabId = await tabIdOf(serviceWorker, url);
  const popup = await openSender(context, extensionId, 'popup');
  const { sessionId, videoId } = await ask(popup, 'sw', 'sw/rec-start', {
    options: { kind: 'steps', source: null, camera: false, cameraDeviceId: null, mic: false, micDeviceId: null, tabAudio: false, captureSteps: true, quality: 'standard', countdown: false, keepHere: false },
    tabId,
    streamId: null,
  });
  await waitForRec(popup, (r) => r?.state === 'recording', 'recording');
  await page.bringToFront();
  await pollUntil(() => page.frames().some((f) => f.url().includes('src/page/frames/pill.html')), { message: 'the pill frame' });
  await delay(900);
  await page.getByRole('button', { name: 'Create bucket' }).click();
  await delay(500);
  await page.getByLabel('Bucket name').click();
  await page.keyboard.type('team-videos');
  await delay(500);
  await page.getByLabel('Access password').click();
  await page.keyboard.type('open-sesame');
  await delay(500);
  await page.getByRole('button', { name: 'Save bucket' }).click();
  await waitForRec(popup, (r) => (r?.stepCount ?? 0) >= 4, 'four steps');
  await delay(800);
  await ask(popup, 'offscreen', 'off/command', { sessionId, command: 'stop', reason: 'stopped' });
  await waitForRec(popup, (r) => r === null, 'idle');
  const steps = await popup.evaluate(async (id) => (await import(chrome.runtime.getURL('src/store/db.js'))).getSteps(id), videoId);
  await popup.close();
  await page.close();
  return { videoId, url, steps };
}

/**
 * The Pattern of the capture as the review page builds it (the text that "Save file" and the
 * server get), as a string.
 * @param {Page} review
 * @param {string} videoId
 * @returns {Promise<string>}
 */
function patternJson(review, videoId) {
  return review.evaluate(async (id) => {
    const db = await import(chrome.runtime.getURL('src/store/db.js'));
    const files = await import(chrome.runtime.getURL('src/review/files.js'));
    const pattern = await files.currentPattern(await db.getVideo(id));
    return (await import(chrome.runtime.getURL('src/lib/pattern.js'))).serializePattern(pattern);
  }, videoId);
}

/**
 * Set SHUTTLE_UX_SHOTS to a folder to also save pictures of the panel (to look at them).
 * @param {Page} page
 * @param {string} name
 */
async function look(page, name) {
  const dir = process.env['SHUTTLE_UX_SHOTS'];
  if (!dir) return;
  await fs.mkdir(dir, { recursive: true });
  await page.screenshot({ path: path.join(dir, `replay-${name}.png`) });
}

/** @param {Page} page @returns {Promise<string[]>} The events the fixture page saw. */
const pageEvents = (page) => page.evaluate(() => /** @type {any} */ (window).events);

/** Whether the temporary outline of the check is in the page right now. @param {Page} page */
const outlineShown = (page) =>
  page.evaluate(() => [...document.documentElement.children].some((el) => el.localName === 'div' && /** @type {HTMLElement} */ (el).style.zIndex === '2147483647'));

/**
 * Opens "Check steps" on the review page and starts on the tab titled `title`.
 * @param {Page} review
 * @param {string} title
 */
async function startCheck(review, title) {
  await look(review, 'strip');
  await review.getByRole('button', { name: 'Check steps' }).click();
  const sheet = review.getByRole('dialog', { name: 'Check steps' });
  await sheet.getByRole('radio', { name: new RegExp(title) }).check();
  await sheet.getByRole('button', { name: 'Start' }).click();
  return sheet;
}

test('check steps and the exports, on a real capture of a fixture page', async ({ context, extensionId, serviceWorker }) => {
  test.setTimeout(240_000);
  await prepareBuild();
  const { videoId, url, steps } = await recordFixture(context, extensionId, serviceWorker);
  expect(steps.map((s) => s.action)).toEqual(['click', 'type', 'type', 'click']);
  expect(steps[2]?.redacted).toBe(true);
  expect(JSON.stringify(steps)).not.toContain('open-sesame');

  const review = await context.newPage();
  await review.setViewportSize({ width: 1280, height: 900 });
  await review.goto(`chrome-extension://${extensionId}/src/review/review.html?id=${videoId}`);
  await review.waitForSelector('html[data-ready]');
  const before = await patternJson(review, videoId);
  const stepsBefore = JSON.stringify(steps);

  // ---- (a) the same page: every step is found, and the check touches nothing ------------------
  const live = await context.newPage();
  await live.setViewportSize({ width: 1280, height: 720 });
  await live.goto(url);
  /** @type {import('@playwright/test').Locator} */
  let sheet = await startCheck(review, 'Replay fixture');
  await expect(sheet.locator('.rvc-count')).toHaveText('Step 1 of 4');
  await expect(sheet.locator('.rvc-status')).toHaveText('Found by its name and kind.');
  await look(review, 'running');
  // The found element is outlined for a moment, then the outline is gone.
  await pollUntil(() => outlineShown(live), { message: 'the outline in the page' });
  await pollUntil(async () => !(await outlineShown(live)), { timeoutMs: 6000, message: 'the outline removed' });
  expect(await pageEvents(live)).toEqual([]);

  // The owner does the step; Shuttle only looks.
  await live.getByRole('button', { name: 'Create bucket' }).click();
  await sheet.getByRole('button', { name: 'Continue' }).click();
  await expect(sheet.locator('.rvc-count')).toHaveText('Step 2 of 4');
  await expect(sheet.locator('.rvc-status')).toHaveText('Found by its name and kind.');
  const eventsAfterCheck = await pageEvents(live);
  // Only the owner's own click reached the page (focus moves with it).
  expect(eventsAfterCheck.filter((e) => e.startsWith('click'))).toEqual(['click:create']);
  expect(eventsAfterCheck.filter((e) => /^(input|change|submit|keydown)/.test(e))).toEqual([]);
  await live.getByLabel('Bucket name').fill('team-videos');
  await sheet.getByRole('button', { name: 'Continue' }).click();
  await expect(sheet.locator('.rvc-count')).toHaveText('Step 3 of 4');
  await expect(sheet.locator('.rvc-status')).toHaveText('Found by its name and kind.');
  await live.getByLabel('Access password').fill('open-sesame');
  await sheet.getByRole('button', { name: 'Continue' }).click();
  await expect(sheet.locator('.rvc-count')).toHaveText('Step 4 of 4');
  await expect(sheet.locator('.rvc-status')).toHaveText('Found by its name and kind.');
  await sheet.getByRole('button', { name: 'Continue' }).click();
  await expect(sheet.getByText('All 4 steps still work.')).toBeVisible();
  // Only the owner's own actions reached the page: the check typed and clicked nothing.
  const events = (await pageEvents(live)).join(' ');
  expect(events).not.toContain('submit');
  expect(await live.locator('#done').textContent()).toBe('');
  await sheet.getByRole('button', { name: 'Copy report' }).click();
  await sheet.locator('.rvc-row').getByRole('button', { name: 'Close' }).click();
  await expect(review.getByRole('dialog', { name: 'Check steps' })).toHaveCount(0);

  // ---- (b) the redesigned page at the same address: the name field is missing --------------------
  const drift = await fs.readFile(DRIFT_HTML, 'utf8');
  await context.route(url, (route) => route.fulfill({ status: 200, contentType: 'text/html', body: drift }));
  await live.goto(url);
  sheet = await startCheck(review, 'Replay fixture');
  await expect(sheet.locator('.rvc-status')).toHaveText('Found by its name and kind.');
  await live.getByRole('button', { name: 'Create bucket' }).click();
  await sheet.getByRole('button', { name: 'Continue' }).click();
  // Step 2: label, id, test id and tag changed: nothing matches any more.
  await expect(sheet.locator('.rvc-count')).toHaveText('Step 2 of 4');
  await expect(sheet.locator('.rvc-status')).toHaveText('Not found. The page may have changed.');
  await sheet.getByRole('button', { name: 'Continue' }).click();
  await expect(sheet.locator('.rvc-count')).toHaveText('Step 3 of 4');
  await expect(sheet.locator('.rvc-status')).toHaveText('Found by its name and kind.');
  await sheet.getByRole('button', { name: 'Continue' }).click();
  // Step 4: two buttons are called "Save bucket" now; the test id still finds the right one.
  await expect(sheet.locator('.rvc-count')).toHaveText('Step 4 of 4');
  await expect(sheet.locator('.rvc-status')).toHaveText('Found by its test name. The first way no longer works.');
  await sheet.getByRole('button', { name: 'Continue' }).click();
  await expect(sheet.getByText('Step 2 no longer works. 4 of 4 steps were checked.')).toBeVisible();
  await look(review, 'done');
  const items = sheet.locator('.rvc-item');
  await expect(items.nth(0).locator('.rvc-pill')).toHaveText('Found');
  await expect(items.nth(1).locator('.rvc-pill')).toHaveText('Not found');
  await expect(items.nth(2).locator('.rvc-pill')).toHaveText('Found');
  await expect(items.nth(3).locator('.rvc-pill')).toHaveText('Found');
  // The report is plain text.
  await review.evaluate(() => {
    /** @type {any} */ (window).clips = [];
    Object.defineProperty(navigator.clipboard, 'writeText', { value: async (/** @type {string} */ t) => void /** @type {any} */ (window).clips.push(t) });
  });
  await sheet.getByRole('button', { name: 'Copy report' }).click();
  const report = await review.evaluate(() => /** @type {any} */ (window).clips.at(-1));
  expect(report).toContain('Shuttle check: ');
  expect(report).toContain('Checked 4 of 4 steps');
  expect(report).toContain('3 ok, 1 missing');
  expect(report).toMatch(/2\. missing: Type "team-videos" in the "Bucket name" field\./);
  expect(report).toMatch(/4\. ok: Click the "Save bucket" button\.\n {3}Found by its test name\. The first way no longer works\./);
  expect(report).not.toContain(server.origin);
  await sheet.locator('.rvc-row').getByRole('button', { name: 'Close' }).click();
  await context.unroute(url);

  // ---- (c) the wrong page: page-mismatch ---------------------------------------------------------------
  await live.goto(`${server.origin}/pages/login.html`);
  sheet = await startCheck(review, 'Log in');
  await expect(sheet.locator('.rvc-status')).toHaveText('Not on this page. Open the page for this step, then Continue.');
  await expect(sheet.locator('.rvc-count')).toHaveText('Step 1 of 4');
  // Continue does not move on while the page is wrong.
  await sheet.getByRole('button', { name: 'Continue' }).click();
  await expect(sheet.locator('.rvc-count')).toHaveText('Step 1 of 4');
  // The panel keeps looking: when the owner opens the page, step 1 is found by itself.
  await live.goto(url);
  await expect(sheet.locator('.rvc-status')).toHaveText('Found by its name and kind.', { timeout: 15_000 });
  await live.goto(`${server.origin}/pages/login.html`);
  await sheet.getByRole('button', { name: 'Skip' }).click();
  await expect(sheet.locator('.rvc-count')).toHaveText('Step 2 of 4');
  await expect(sheet.locator('.rvc-status')).toHaveText('Not on this page. Open the page for this step, then Continue.');
  await sheet.getByRole('button', { name: 'Stop' }).click();
  await expect(sheet.getByText('0 of 4 steps were checked. Step 2 was not on its page.')).toBeVisible();
  await expect(sheet.locator('.rvc-item').nth(0).locator('.rvc-pill')).toHaveText('Skipped');
  await expect(sheet.locator('.rvc-item').nth(1).locator('.rvc-pill')).toHaveText('Other page');
  await sheet.locator('.rvc-row').getByRole('button', { name: 'Close' }).click();

  // ---- exports ------------------------------------------------------------------------------------------
  // The Export menu saves with chrome.downloads; the file is read back from the blob it was given.
  await review.evaluate(() => {
    /** @type {any} */ const w = window;
    w.saved = [];
    /** @type {any} */ (chrome.downloads).download = (async (/** @type {any} */ o) => {
      w.saved.push({ filename: o.filename, text: await (await fetch(o.url)).text() });
      return 1;
    });
  });
  await review.getByRole('button', { name: 'Export' }).click();
  await review.getByRole('menuitem', { name: 'Playwright test (.spec.js)' }).click();
  await review.getByRole('button', { name: 'Export' }).click();
  await review.getByRole('menuitem', { name: 'Chrome Recorder (.json)' }).click();
  await pollUntil(async () => (await review.evaluate(() => /** @type {any} */ (window).saved.length)) === 2, { message: 'two files saved' });
  /** @type {{ filename: string, text: string }[]} */
  const saved = await review.evaluate(() => /** @type {any} */ (window).saved);
  const spec = saved.find((f) => f.filename.endsWith('.spec.js'));
  const recorder = saved.find((f) => f.filename.endsWith('.recorder.json'));
  expect(spec?.filename).toMatch(/^Shuttle\/.+\.spec\.js$/);
  expect(recorder?.filename).toMatch(/^Shuttle\/.+\.recorder\.json$/);
  expect(spec?.text).not.toContain('open-sesame');
  expect(recorder?.text).not.toContain('open-sesame');
  expect(spec?.text).toContain("ask('SHUTTLE_ACCESS_PASSWORD')");
  const file = JSON.parse(recorder?.text ?? '{}');
  expect(file.steps.map((/** @type {any} */ s) => s.type)).toEqual(['setViewport', 'navigate', 'click', 'click', 'change', 'click', 'change', 'click']);

  // The exported Playwright test runs against the fixture page and passes. Its `import` is
  // replaced by stand-ins that hand the test body to this process (the real runner cannot start a
  // test inside a test), then the body runs on a page of this browser.
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'shuttle-replay-'));
  const specFile = path.join(dir, 'replay.spec.mjs');
  const text = (spec?.text ?? '').replace("import { expect, test } from '@playwright/test';", 'const { expect, test } = globalThis.shuttleReplayHarness;');
  expect(text).not.toBe(spec?.text);
  await fs.writeFile(specFile, text);
  /** @type {null | ((args: { page: Page }) => Promise<void>)} */
  let body = null;
  const harness = { expect, test: Object.assign((/** @type {string} */ _name, /** @type {any} */ fn) => void (body = fn), { use: () => undefined }) };
  /** @type {any} */ (globalThis).shuttleReplayHarness = harness;
  process.env['SHUTTLE_ACCESS_PASSWORD'] = 'open-sesame';
  await import(pathToFileURL(specFile).href);
  expect(body).not.toBeNull();
  const runner = await context.newPage();
  await runner.setViewportSize({ width: 1280, height: 720 });
  await /** @type {any} */ (body)({ page: runner });
  await expect(runner.locator('#done')).toHaveText('Created team-videos with access');
  delete process.env['SHUTTLE_ACCESS_PASSWORD'];
  await fs.rm(dir, { recursive: true, force: true });

  // Without the hidden value the exported test says what to do and does not guess.
  const failing = await context.newPage();
  await expect(/** @type {any} */ (body)({ page: failing })).rejects.toThrow(/Set SHUTTLE_ACCESS_PASSWORD first\. Ask the user/);

  // ---- nothing was stored by any of it ------------------------------------------------------------------
  const after = await patternJson(review, videoId);
  expect(after).toBe(before);
  const stepsAfter = JSON.stringify(
    await review.evaluate(async (id) => (await import(chrome.runtime.getURL('src/store/db.js'))).getSteps(id), videoId),
  );
  expect(stepsAfter).toBe(stepsBefore);
});
