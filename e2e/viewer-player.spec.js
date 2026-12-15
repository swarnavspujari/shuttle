// @ts-check
/**
 * The viewer page's branded video player in a real browser (no extension), against the real
 * server code (`server/test/node-host.js`) with a small real WebM: the Shuttle controls replace
 * the browser's, the keys (Space or K, arrows, F, M, C, < and >), the seek bar with mouse, keyboard
 * and touch, volume, speed, captions, the controls fading while playing, a phone-width screen,
 * transcript and steps seeking, Copy for AI and "Download steps file" (also on a link with a
 * password), the brand mark on the password page, and that none of it trips the strict CSP.
 */

import { readFile } from 'node:fs/promises';
import { chromium, expect, test } from '@playwright/test';
import { browserChoice } from './fixtures.js';
import { publishVideo, recordWebm, startServer } from './viewer-support.js';

const PASSWORD = 'k7m2-x9qp-4tfa';
const AI_TEXT = readFile(new URL('../server/test/fixtures/ai.md', import.meta.url), 'utf8');

/** @type {import('@playwright/test').Browser} */
let browser;
/** @type {any} */
let server;
/** @type {{ link: string }} */
let open;
/** @type {{ link: string }} */
let locked;

test.beforeAll(async () => {
  test.setTimeout(120_000);
  browser = await chromium.launch({ ...browserChoice(), headless: true });
  server = await startServer();
  const webm = await recordWebm(browser, 9);
  open = await publishVideo(server, { webm, durationMs: 9000 });
  locked = await publishVideo(server, { webm, durationMs: 9000, password: PASSWORD });
});

test.afterAll(async () => {
  await browser?.close();
  await server?.stop();
});

/**
 * A fresh browser window on the viewer, with every console error, page error and CSP violation
 * collected.
 * @param {import('@playwright/test').BrowserContextOptions} [options]
 */
async function watch(options = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, ...options });
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: server.origin });
  const page = await context.newPage();
  /** @type {string[]} */
  const problems = [];
  page.on('console', (m) => {
    if (m.type() === 'error') problems.push(m.text());
  });
  page.on('pageerror', (e) => problems.push(String(e)));
  return { context, page, problems };
}

/** @param {import('@playwright/test').Page} page the viewer page, ready to play */
async function ready(page) {
  await page.locator('video').evaluate((v) => {
    const video = /** @type {HTMLVideoElement} */ (v);
    return video.readyState >= 1 ? true : new Promise((r) => video.addEventListener('loadedmetadata', () => r(true), { once: true }));
  });
}

/** @param {import('@playwright/test').Page} page */
const media = (page) =>
  page.evaluate(() => {
    const v = /** @type {HTMLVideoElement} */ (document.querySelector('video'));
    return { t: v.currentTime, d: v.duration, paused: v.paused, rate: v.playbackRate, muted: v.muted, volume: v.volume };
  });

/** The player's own time text for a number of seconds. @param {number} seconds */
const clock = (seconds) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

/** Nothing has focus: the page itself. @param {import('@playwright/test').Page} page */
const unfocus = (page) => page.evaluate(() => /** @type {HTMLElement} */ (document.activeElement)?.blur());

test('without JavaScript the browser controls play the video and Copy for AI is a text link', async () => {
  const { context, page } = await watch({ javaScriptEnabled: false });
  await page.goto(open.link);
  await expect(page.locator('video')).toHaveJSProperty('controls', true);
  await expect(page.locator('[data-bar]')).toBeHidden();
  await expect(page.locator('[data-big]')).toBeHidden();
  await expect(page.locator('.v-actions').getByRole('link', { name: 'Open text for AI' })).toBeVisible();
  await context.close();
});

test('the Shuttle controls replace the browser controls, each with a name', async () => {
  const { context, page, problems } = await watch();
  await page.goto(open.link);
  await ready(page);
  await expect(page.locator('video')).toHaveJSProperty('controls', false);
  expect(await page.locator('video').getAttribute('controls')).toBeNull();
  await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Play video', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Mute', exact: true })).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByRole('slider', { name: 'Volume' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Captions', exact: true })).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByRole('button', { name: 'Full screen', exact: true })).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByRole('combobox', { name: 'Speed' })).toHaveValue('1');
  const seek = page.getByRole('slider', { name: 'Seek' });
  const total = clock((await media(page)).d);
  await expect(seek).toHaveAttribute('aria-valuenow', '0');
  await expect(seek).toHaveAttribute('aria-valuetext', `0:00 of ${total}`);
  await expect(page.locator('label[for="speed"]')).toHaveCount(0);
  await expect(page.locator('.n-player-time')).toHaveText(`0:00 / ${total}`);
  expect(problems).toEqual([]);
  await context.close();
});

test('keyboard: Space and K play and pause; arrows move 5 s; M, C, < and > and F work from the page', async () => {
  const { context, page, problems } = await watch();
  await page.goto(open.link);
  await ready(page);
  await unfocus(page);
  const playBtn = page.locator('[data-play]');

  await page.keyboard.press('k');
  await expect.poll(async () => (await media(page)).paused).toBe(false);
  await expect(playBtn).toHaveAttribute('aria-label', 'Pause');
  await expect(page.locator('[data-big]')).toBeHidden();
  await page.keyboard.press('k');
  await expect.poll(async () => (await media(page)).paused).toBe(true);
  await expect(playBtn).toHaveAttribute('aria-label', 'Play');
  await page.keyboard.press(' ');
  await expect.poll(async () => (await media(page)).paused).toBe(false);
  await page.keyboard.press(' ');
  await expect.poll(async () => (await media(page)).paused).toBe(true);

  // Arrows: 5 s (from where it stopped, a little after 0).
  const before = (await media(page)).t;
  await page.keyboard.press('ArrowRight');
  await expect.poll(async () => (await media(page)).t).toBeCloseTo(before + 5, 0);
  await page.keyboard.press('ArrowLeft');
  await expect.poll(async () => (await media(page)).t).toBeCloseTo(before, 0);
  const seek = page.getByRole('slider', { name: 'Seek' });
  await page.keyboard.press('ArrowRight');
  await expect(seek).toHaveAttribute('aria-valuetext', /^0:0[5-6] of \d+:\d\d$/);

  // Mute.
  await page.keyboard.press('m');
  await expect(page.getByRole('button', { name: 'Mute', exact: true })).toHaveAttribute('aria-pressed', 'true');
  expect((await media(page)).muted).toBe(true);
  await page.keyboard.press('m');
  expect((await media(page)).muted).toBe(false);

  // Speed: > goes up a step, < goes down; the menu follows.
  const speed = page.getByRole('combobox', { name: 'Speed' });
  await page.keyboard.press('>');
  await expect(speed).toHaveValue('1.25');
  expect((await media(page)).rate).toBe(1.25);
  await page.keyboard.press('<');
  await page.keyboard.press('<');
  await expect(speed).toHaveValue('0.5');
  await page.keyboard.press('<');
  await expect(speed).toHaveValue('0.5');
  await page.keyboard.press('>');
  await page.keyboard.press('>');
  await expect(speed).toHaveValue('1.25');

  // Captions: C shows the line of the current second above the controls.
  await page.locator('.n-tline', { hasText: 'First, open the R2 page.' }).click();
  const captionBox = page.locator('[data-captions-box]');
  await expect(captionBox).toBeHidden();
  await page.keyboard.press('c');
  await expect(page.getByRole('button', { name: 'Captions', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(captionBox).toBeVisible();
  await expect(captionBox).toHaveText('First, open the R2 page.');
  await page.keyboard.press('c');
  await expect(captionBox).toBeHidden();

  // Full screen: F, then F again.
  if (await page.evaluate(() => document.fullscreenEnabled)) {
    await unfocus(page);
    await page.keyboard.press('f');
    await expect.poll(() => page.evaluate(() => document.fullscreenElement?.hasAttribute('data-player') ?? false)).toBe(true);
    await expect(page.getByRole('button', { name: 'Full screen', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('f');
    await expect.poll(() => page.evaluate(() => document.fullscreenElement === null)).toBe(true);
  }

  expect(problems).toEqual([]);
  await context.close();
});

test('keys stay with the field being typed in, and a button keeps its own Space', async () => {
  const { context, page } = await watch();
  await page.goto(open.link);
  await ready(page);
  const search = page.getByRole('searchbox', { name: 'Search transcript' });
  await search.click();
  await page.keyboard.type('k m c f');
  await expect(search).toHaveValue('k m c f');
  expect((await media(page)).paused).toBe(true);
  expect((await media(page)).muted).toBe(false);
  // Space on the Mute button presses Mute (not Play).
  await page.getByRole('button', { name: 'Mute', exact: true }).focus();
  await page.keyboard.press(' ');
  expect((await media(page)).muted).toBe(true);
  expect((await media(page)).paused).toBe(true);
  // Arrows on the tabs still move between the tabs.
  await page.getByRole('tab', { name: /Transcript/ }).focus();
  const t0 = (await media(page)).t;
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('tab', { name: /Steps/ })).toBeFocused();
  expect((await media(page)).t).toBe(t0);
  await context.close();
});

test('the seek bar: click, drag, keys, the played and buffered ranges, a spoken value', async () => {
  const { context, page, problems } = await watch();
  await page.goto(open.link);
  await ready(page);
  const seek = page.getByRole('slider', { name: 'Seek' });
  const box = /** @type {{ x: number, y: number, width: number, height: number }} */ (await seek.boundingBox());
  const y = box.y + box.height / 2;
  const d = (await media(page)).d;

  await page.mouse.click(box.x + box.width * 0.5, y);
  await expect.poll(async () => (await media(page)).t).toBeGreaterThan(d * 0.5 - 0.4);
  expect((await media(page)).t).toBeLessThan(d * 0.5 + 0.4);
  const mid = Math.floor((await media(page)).t);
  await expect(seek).toHaveAttribute('aria-valuenow', String(mid));
  await expect(seek).toHaveAttribute('aria-valuetext', `0:0${mid} of ${clock(d)}`);
  await expect(page.locator('.n-player-time')).toHaveText(new RegExp(`^0:0${mid} / `));

  // The played range follows the position; the buffered range covers it.
  const widths = await page.evaluate(() => ({
    played: parseFloat(/** @type {HTMLElement} */ (document.querySelector('[data-played]')).style.width),
    buffered: parseFloat(/** @type {HTMLElement} */ (document.querySelector('[data-buffered]')).style.width),
  }));
  expect(widths.played).toBeGreaterThan(40);
  expect(widths.played).toBeLessThan(60);
  expect(widths.buffered).toBeGreaterThanOrEqual(widths.played);

  // Drag.
  await page.mouse.move(box.x + box.width * 0.25, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.5, y, { steps: 4 });
  await page.mouse.move(box.x + box.width * 0.75, y, { steps: 4 });
  await page.mouse.up();
  await expect.poll(async () => (await media(page)).t).toBeGreaterThan(d * 0.75 - 0.4);
  expect((await media(page)).t).toBeLessThan(d * 0.75 + 0.4);
  await expect(seek).toBeFocused();

  // Keys on the slider.
  await page.keyboard.press('Home');
  await expect.poll(async () => (await media(page)).t).toBe(0);
  await page.keyboard.press('ArrowUp');
  await expect.poll(async () => (await media(page)).t).toBeCloseTo(5, 0);
  await page.keyboard.press('ArrowDown');
  await expect.poll(async () => (await media(page)).t).toBeCloseTo(0, 0);
  await page.keyboard.press('End');
  await expect.poll(async () => (await media(page)).t).toBeCloseTo(d, 0);
  await expect(seek).toHaveAttribute('aria-valuenow', String(Math.floor(d)));

  // At the end the play button offers Replay, and plays from the start.
  await expect(page.locator('[data-play]')).toHaveAttribute('aria-label', /^(Replay|Play)$/);
  await page.locator('[data-play]').click();
  await expect.poll(async () => (await media(page)).paused).toBe(false);
  expect((await media(page)).t).toBeLessThan(d - 1);
  expect(problems).toEqual([]);
  await context.close();
});

test('volume: the level slider and Mute agree; unmuting from silence brings sound back', async () => {
  const { context, page } = await watch();
  await page.goto(open.link);
  await ready(page);
  const level = page.getByRole('slider', { name: 'Volume' });
  const mute = page.getByRole('button', { name: 'Mute', exact: true });
  await level.fill('40');
  expect((await media(page)).volume).toBeCloseTo(0.4, 2);
  expect((await media(page)).muted).toBe(false);
  await mute.click();
  expect((await media(page)).muted).toBe(true);
  await expect(mute).toHaveAttribute('aria-pressed', 'true');
  await expect(level).toHaveValue('0');
  await mute.click();
  expect((await media(page)).muted).toBe(false);
  expect((await media(page)).volume).toBeCloseTo(0.4, 2);
  await expect(level).toHaveValue('40');
  await level.fill('0');
  expect((await media(page)).muted).toBe(true);
  await mute.click();
  expect((await media(page)).muted).toBe(false);
  expect((await media(page)).volume).toBeGreaterThan(0);
  await context.close();
});

test('speed menu: choosing a speed changes the playback rate', async () => {
  const { context, page } = await watch();
  await page.goto(open.link);
  await ready(page);
  const speed = page.getByRole('combobox', { name: 'Speed' });
  await speed.selectOption('2');
  expect((await media(page)).rate).toBe(2);
  await speed.selectOption('0.5');
  expect((await media(page)).rate).toBe(0.5);
  await context.close();
});

test('mouse: the big button starts it, a click on the picture pauses, the controls fade while playing and come back', async () => {
  const { context, page, problems } = await watch();
  await page.goto(open.link);
  await ready(page);
  const big = page.getByRole('button', { name: 'Play video', exact: true });
  const player = page.locator('[data-player]');
  const bar = page.locator('[data-bar]');
  await big.click();
  await expect(big).toBeHidden();
  await expect.poll(async () => (await media(page)).paused).toBe(false);
  await expect(player).toHaveClass(/is-idle/, { timeout: 8000 });
  await expect(bar).toHaveCSS('opacity', '0');
  const box = /** @type {{ x: number, y: number, width: number, height: number }} */ (await player.boundingBox());
  await page.mouse.move(box.x + box.width / 2 + 40, box.y + box.height / 2 - 30);
  await expect(player).not.toHaveClass(/is-idle/);
  await expect(bar).toHaveCSS('opacity', '1');
  // The picture is a play/pause button for the mouse.
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2 - 30);
  await expect.poll(async () => (await media(page)).paused).toBe(true);
  await expect(player).not.toHaveClass(/is-idle/);
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2 - 30);
  await expect.poll(async () => (await media(page)).paused).toBe(false);
  expect(problems).toEqual([]);
  await context.close();
});

test('keyboard focus is visible on the controls and keeps them on screen while playing', async () => {
  const { context, page } = await watch();
  await page.goto(open.link);
  await ready(page);
  await page.getByRole('button', { name: 'Play video', exact: true }).click();
  await page.getByRole('button', { name: 'Mute', exact: true }).focus();
  await page.keyboard.press('Tab'); // Volume
  await page.keyboard.press('Tab'); // Speed
  const speed = page.getByRole('combobox', { name: 'Speed' });
  await expect(speed).toBeFocused();
  const ring = await speed.evaluate((el) => getComputedStyle(el).outlineStyle);
  expect(ring).not.toBe('none');
  await page.waitForTimeout(3500);
  await expect(page.locator('[data-bar]')).toHaveCSS('opacity', '1');
  await context.close();
});

test('reduced motion: the controls do not animate', async () => {
  const { context, page } = await watch({ reducedMotion: 'reduce' });
  await page.goto(open.link);
  await ready(page);
  const seconds = await page.locator('[data-bar]').evaluate((el) => parseFloat(getComputedStyle(el).transitionDuration));
  expect(seconds).toBeLessThan(0.001);
  await context.close();
});

test('phone width: 40 px targets, no sideways scroll, the volume slider gives way to Mute, a first tap shows the controls', async () => {
  const { context, page, problems } = await watch({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
  await page.goto(open.link);
  await ready(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await expect(page.getByRole('slider', { name: 'Volume' })).toBeHidden();
  for (const name of ['Play', 'Mute', 'Captions', 'Full screen']) {
    const box = await page.getByRole('button', { name, exact: true }).boundingBox();
    expect(box && box.width >= 40 && box.height >= 40, `${name} is at least 40 x 40`).toBe(true);
  }
  const player = page.locator('[data-player]');
  const frame = /** @type {{ x: number, y: number, width: number, height: number }} */ (await player.boundingBox());
  expect(frame.x).toBeGreaterThanOrEqual(0);
  expect(frame.x + frame.width).toBeLessThanOrEqual(390);
  for (const el of await page.locator('[data-bar] button, [data-bar] select').all()) {
    const b = /** @type {{ x: number, width: number }} */ (await el.boundingBox());
    expect(b.x).toBeGreaterThanOrEqual(frame.x);
    expect(b.x + b.width).toBeLessThanOrEqual(frame.x + frame.width + 0.5);
  }

  await page.getByRole('button', { name: 'Play video', exact: true }).tap();
  await expect.poll(async () => (await media(page)).paused).toBe(false);
  await expect(player).toHaveClass(/is-idle/, { timeout: 8000 });
  // The first tap on the picture shows the controls and keeps playing; the next one pauses.
  const cx = frame.x + frame.width / 2;
  const cy = frame.y + frame.height / 3;
  await page.touchscreen.tap(cx, cy);
  await expect(player).not.toHaveClass(/is-idle/);
  expect((await media(page)).paused).toBe(false);
  await page.touchscreen.tap(cx, cy);
  await expect.poll(async () => (await media(page)).paused).toBe(true);

  // A tap on the seek bar moves there.
  const seek = /** @type {{ x: number, y: number, width: number, height: number }} */ (await page.getByRole('slider', { name: 'Seek' }).boundingBox());
  const d = (await media(page)).d;
  await page.touchscreen.tap(seek.x + seek.width * 0.8, seek.y + seek.height / 2);
  await expect.poll(async () => (await media(page)).t).toBeGreaterThan(d * 0.8 - 0.5);
  expect(problems).toEqual([]);
  await context.close();
});

test('transcript click-to-seek and a step\'s "jump to time" still work with the new player', async () => {
  const { context, page, problems } = await watch();
  await page.goto(open.link);
  await ready(page);
  const line = page.locator('.n-tline', { hasText: 'Then choose Create bucket.' });
  await line.click();
  await expect.poll(async () => (await media(page)).t).toBeCloseTo(5, 0);
  await expect(line).toHaveAttribute('aria-current', 'true');
  await expect(page.getByRole('slider', { name: 'Seek' })).toHaveAttribute('aria-valuenow', '5');

  await page.getByRole('tab', { name: /Steps/ }).click();
  await page.getByRole('button', { name: 'Play from 0:03' }).click();
  await expect.poll(async () => (await media(page)).paused).toBe(false);
  expect((await media(page)).t).toBeGreaterThanOrEqual(2.9);
  await expect(page.locator('#step-3')).toHaveAttribute('aria-current', 'step');
  expect(problems).toEqual([]);
  await context.close();
});

test('Copy for AI is the main button and copies the AI text; "Download steps file" saves the steps', async () => {
  const { context, page, problems } = await watch();
  await page.goto(open.link);
  await ready(page);
  const copy = page.locator('.v-actions').getByRole('button', { name: 'Copy for AI' });
  await expect(copy).toHaveClass(/n-btn-primary/);
  await copy.click();
  await expect(page.locator('.n-toast')).toHaveText('Copied for AI. Paste it into your AI.');
  const ai = (await AI_TEXT).replace(/\r\n/g, '\n');
  expect((await page.evaluate(() => navigator.clipboard.readText())).replace(/\r\n/g, '\n')).toBe(ai);

  await page.getByRole('tab', { name: /Steps/ }).click();
  await expect(page.getByText('Open for programs')).toHaveCount(0);
  const download = page.getByRole('link', { name: 'Download steps file' });
  await expect(download).toBeVisible();
  await expect(download).not.toHaveClass(/n-btn-primary/);
  const [file] = await Promise.all([page.waitForEvent('download'), download.click()]);
  expect(file.suggestedFilename()).toMatch(/-steps\.json$/);
  const saved = JSON.parse(await readFile(await file.path(), 'utf8'));
  expect(saved.schema).toBe('shuttle.pattern');
  expect(saved.steps.length).toBe(6);
  expect(problems).toEqual([]);
  await context.close();
});

test('a link with a password: the gate shows the logo, and after unlocking the player, Copy for AI and the steps file work', async () => {
  test.setTimeout(120_000);
  const { context, page, problems } = await watch({ colorScheme: 'dark' });
  page.setDefaultTimeout(60_000);
  await page.goto(locked.link);
  await expect(page.getByRole('heading', { name: 'This video needs a password' })).toBeVisible();
  const mark = page.getByRole('img', { name: 'Shuttle' });
  await expect(mark).toBeVisible();
  expect(await mark.evaluate((img) => /** @type {HTMLImageElement} */ (img).complete && /** @type {HTMLImageElement} */ (img).naturalWidth > 0)).toBe(true);
  const markBox = /** @type {{ width: number, height: number }} */ (await mark.boundingBox());
  expect(markBox.width).toBe(32);
  expect(markBox.height).toBe(32);

  await page.locator('#gate-password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Watch video' }).click();
  await expect(page.locator('video')).toBeVisible();
  await ready(page);
  await expect(page.locator('video')).toHaveJSProperty('controls', false);
  await unfocus(page);
  await page.keyboard.press('k');
  await expect.poll(async () => (await media(page)).paused).toBe(false);

  await page.locator('.v-actions').getByRole('button', { name: 'Copy for AI' }).click();
  await expect(page.locator('.n-toast')).toHaveText('Copied for AI. Paste it into your AI.');
  expect((await page.evaluate(() => navigator.clipboard.readText())).replace(/\r\n/g, '\n')).toBe((await AI_TEXT).replace(/\r\n/g, '\n'));
  await page.getByRole('tab', { name: /Steps/ }).click();
  const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'Download steps file' }).click()]);
  expect(JSON.parse(await readFile(await file.path(), 'utf8')).schema).toBe('shuttle.pattern');
  expect(problems.filter((p) => !/status of 401/.test(p))).toEqual([]);
  await context.close();
});
