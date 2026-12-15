// @ts-check
/**
 * The share page as a document, in a real browser (no extension) against the real server code:
 * the printout (print media in dark mode, a PDF of 12 steps, every step whole on its page), the
 * "Print or save as PDF" button preparing the page, the chapter list (keyboard, seek) and the page
 * of a video the server removed. Unit tests for the markup are server/test/viewer-doc.test.js.
 */

import { readFile } from 'node:fs/promises';
import { chromium, expect, test } from '@playwright/test';
import { browserChoice } from './fixtures.js';
import { publishVideo, recordWebm, startServer } from './viewer-support.js';

/** The printable width of A4 with 12 mm side margins, in CSS px (the viewport the printout is laid out in). */
const PAPER = { width: 703, height: 1017 };

/** @type {import('@playwright/test').Browser} */
let browser;
/** @type {any} */
let server;
/** @type {{ link: string, slug: string, id: string }} */
let video;
/** @type {{ link: string, slug: string, id: string }} */
let stepsOnly;
/** @type {Buffer} */
let webmFile;
/** @type {Buffer[]} */
let pictures;

/** @param {string} path @param {string} method @param {BodyInit|null} [body] @param {string} [type] */
const api = (path, method, body = null, type = 'application/json') =>
  fetch(`${server.origin}${path}`, { method, headers: { Authorization: `Bearer ${server.ownerKey}`, 'Content-Type': type }, body });

/**
 * A pattern of 12 steps in 3 sections, with notes, what was said and one tall screenshot.
 * @param {string} title
 */
async function twelveSteps(title) {
  const base = JSON.parse(await readFile(new URL('../server/test/fixtures/pattern.json', import.meta.url), 'utf8'));
  const proto = base.steps[0];
  base.title = title;
  base.steps = Array.from({ length: 12 }, (_, i) => ({
    ...proto,
    index: i + 1,
    id: `s_step${String(i + 1).padStart(6, '0')}`,
    videoMs: 500 + i * 900,
    instruction: `Step ${i + 1}: do the thing number ${i + 1} on the page.`,
    screenshot: `steps/step-${String(i + 1).padStart(2, '0')}.webp`,
    page: { ...proto.page, url: `https://dash.example.com/page/${i + 1}` },
    ...(i % 4 === 0 ? { section: `Part ${i / 4 + 1}: ${['Sign in', 'Set up', 'Check'][i / 4]}` } : {}),
    ...(i % 3 === 1 ? { note: `Careful with step ${i + 1}. It cannot be undone.` } : {}),
    ...(i % 2 === 0 ? { said: `At this point I click the button for step ${i + 1}.` } : {}),
  }));
  return JSON.stringify(base);
}

/**
 * Real WebP pictures (a canvas in the browser makes them): 1440x900, and step 7 is a tall 900x2600.
 * @returns {Promise<Buffer[]>}
 */
async function makePictures() {
  const page = await browser.newPage();
  await page.goto('about:blank');
  const b64 = await page.evaluate(async () => {
    const out = [];
    for (let i = 0; i < 12; i++) {
      const tall = i === 6;
      const c = document.createElement('canvas');
      c.width = tall ? 900 : 1440;
      c.height = tall ? 2600 : 900;
      const g = /** @type {CanvasRenderingContext2D} */ (c.getContext('2d'));
      g.fillStyle = `hsl(${i * 30} 60% 80%)`;
      g.fillRect(0, 0, c.width, c.height);
      g.fillStyle = '#000';
      g.font = '96px sans-serif';
      g.fillText(`Step ${i + 1}`, 60, 160);
      const blob = await new Promise((r) => c.toBlob(r, 'image/webp', 0.6));
      const buf = new Uint8Array(await /** @type {Blob} */ (blob).arrayBuffer());
      let s = '';
      for (const b of buf) s += String.fromCharCode(b);
      out.push(btoa(s));
    }
    return out;
  });
  await page.close();
  return b64.map((s) => Buffer.from(s, 'base64'));
}

/** @param {string} id @param {string} patternJson @param {Buffer[]} pictures */
async function sendSteps(id, patternJson, pictures) {
  expect((await api(`/api/videos/${id}/files/pattern.json`, 'PUT', patternJson)).status).toBe(200);
  for (let i = 0; i < pictures.length; i++) {
    const r = await api(`/api/videos/${id}/files/steps%2Fstep-${String(i + 1).padStart(2, '0')}.webp`, 'PUT', new Uint8Array(pictures[i]), 'image/webp');
    expect(r.status).toBe(200);
  }
}

test.beforeAll(async () => {
  test.setTimeout(120_000);
  browser = await chromium.launch({ ...browserChoice(), headless: true });
  server = await startServer();
  pictures = await makePictures();
  webmFile = await recordWebm(browser, 4);
  video = await publishVideo(server, { webm: webmFile, durationMs: 12000, steps: false, allowDownload: true });
  await sendSteps(video.id, await twelveSteps('Set up the thing'), pictures);

  const id = `v_${Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64url')}`;
  const made = await (await api('/api/videos', 'POST', JSON.stringify({ id, title: 'Set up the thing (steps)', kind: 'steps' }))).json();
  stepsOnly = { id, slug: made.video.slug, link: `${server.origin}/v/${made.video.slug}` };
  await sendSteps(id, await twelveSteps('Set up the thing (steps)'), pictures);
});

test.afterAll(async () => {
  await browser?.close();
  await server?.stop();
});

/**
 * A page in print media (as the browser prints it), in the system theme `scheme`, laid out at paper width,
 * with every picture loaded (what the Print button and `beforeprint` do before the dialog opens).
 * @param {string} link @param {'light'|'dark'} scheme
 */
async function printPage(link, scheme) {
  const context = await browser.newContext({ viewport: PAPER, colorScheme: scheme });
  const page = await context.newPage();
  /** @type {string[]} */
  const problems = [];
  page.on('console', (m) => m.type() === 'error' && problems.push(m.text()));
  page.on('pageerror', (e) => problems.push(String(e)));
  await page.goto(link);
  await page.evaluate(() => window.dispatchEvent(new Event('beforeprint')));
  await page.waitForFunction(() => [...document.querySelectorAll('[data-steps] img')].every((i) => /** @type {HTMLImageElement} */ (i).complete && /** @type {HTMLImageElement} */ (i).naturalWidth > 0), null, { timeout: 15_000 });
  await page.emulateMedia({ media: 'print', colorScheme: scheme });
  return { context, page, problems };
}

/** The report of a printout: what is shown, the light colors, and how tall each step is. @param {import('@playwright/test').Page} page */
const measure = (page) =>
  page.evaluate(() => {
    const shown = (/** @type {Element} */ el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden';
    };
    const steps = [...document.querySelectorAll('.n-step')];
    return {
      bodyBg: getComputedStyle(document.body).backgroundColor,
      htmlBg: getComputedStyle(document.documentElement).backgroundColor,
      color: getComputedStyle(document.body).color,
      scheme: getComputedStyle(document.documentElement).colorScheme,
      stepsShown: steps.filter(shown).length,
      sectionsShown: [...document.querySelectorAll('.v-section-title')].filter(shown).map((e) => e.textContent),
      notesShown: [...document.querySelectorAll('.v-step-note')].filter(shown).length,
      saidShown: [...document.querySelectorAll('.v-step-said')].filter(shown).length,
      urlsShown: [...document.querySelectorAll('.v-step-page')].filter(shown).length,
      picturesShown: [...document.querySelectorAll('.n-step img')].filter(shown).length,
      goalShown: shown(/** @type {Element} */ (document.querySelector('.v-goal'))),
      linkShown: shown(/** @type {Element} */ (document.querySelector('.v-foot-link'))),
      titleShown: shown(/** @type {Element} */ (document.querySelector('.v-title'))),
      hidden: ['.v-actions', '[data-print]', '.v-player-col', '[data-tabs]', '.v-tabs', '.v-main-video [data-panel="transcript"]', '.v-shot-dialog', '.v-step-time', '.v-chapters', '.v-steps-actions']
        .filter((s) => document.querySelector(s) && shown(/** @type {Element} */ (document.querySelector(s)))),
      breakInside: [...new Set(steps.map((s) => getComputedStyle(s).breakInside))],
      overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      stepBoxes: steps.map((s) => {
        const r = s.getBoundingClientRect();
        const img = s.querySelector('img');
        const ir = img ? img.getBoundingClientRect() : null;
        return { top: r.top + scrollY, height: r.height, bottom: r.bottom + scrollY, imgHeight: ir ? ir.height : 0, imgWidth: ir ? ir.width : 0, width: r.width };
      }),
    };
  });

for (const [name, get] of /** @type {const} */ ([['video link', () => video], ['steps-only link', () => stepsOnly]])) {
  test(`print, ${name}, system theme dark: light page, everything that belongs in the document and nothing else`, async () => {
    const { context, page, problems } = await printPage(get().link, 'dark');
    const m = await measure(page);
    expect(m.bodyBg).toBe('rgb(255, 255, 255)');
    expect(m.htmlBg).toBe('rgb(255, 255, 255)');
    expect(m.scheme).toBe('light');
    const [r, g, b] = (m.color.match(/\d+/g) || []).map(Number);
    expect(Math.max(r, g, b)).toBeLessThan(80); // dark text
    expect(m.titleShown).toBe(true);
    expect(m.goalShown).toBe(true);
    expect(m.linkShown).toBe(true);
    expect(m.stepsShown).toBe(12);
    expect(m.sectionsShown).toEqual(['Part 1: Sign in', 'Part 2: Set up', 'Part 3: Check']);
    expect(m.notesShown).toBe(4);
    expect(m.saidShown).toBe(6);
    expect(m.urlsShown).toBe(12);
    expect(m.picturesShown).toBe(12);
    expect(m.hidden).toEqual([]);
    expect(m.breakInside).toEqual(['avoid']);
    expect(m.overflowX).toBe(false);
    expect(problems).toEqual([]);
    await context.close();
  });
}

test('print: a step is never taller than a page, pictures fit the width and stay under the height cap', async () => {
  const { context, page } = await printPage(stepsOnly.link, 'light');
  const m = await measure(page);
  const cap = (110 / 25.4) * 96; // 110 mm in CSS px
  for (const [i, s] of m.stepBoxes.entries()) {
    expect(s.height, `step ${i + 1} fits a page`).toBeLessThanOrEqual(PAPER.height);
    expect(s.imgWidth, `picture ${i + 1} within the page`).toBeLessThanOrEqual(PAPER.width);
    expect(s.imgHeight, `picture ${i + 1} under the cap`).toBeLessThanOrEqual(cap + 1);
  }
  // The tall screenshot is shrunk to the cap, in proportion (900 x 2600).
  const tall = m.stepBoxes[6];
  expect(tall.imgHeight).toBeGreaterThan(cap - 2);
  expect(Math.abs(tall.imgWidth / tall.imgHeight - 900 / 2600)).toBeLessThan(0.01);
  await context.close();
});

/** Pages in a PDF made by Chromium: its page objects are written as plain `/Type /Page` entries. @param {Buffer} pdf */
const pdfPages = (pdf) => (pdf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length;

/**
 * Greedy pagination of whole blocks: the number of pages the blocks need when none may split. The
 * gap between two blocks counts only when they sit on the same page (a page break drops it).
 * @param {number[]} heights @param {number} page @param {number} gap
 */
function pagesNeeded(heights, page, gap) {
  let pages = 1;
  let used = 0;
  for (const h of heights) {
    const next = used === 0 ? h : used + gap + h;
    if (next > page && used > 0) {
      pages++;
      used = h;
    } else {
      used = next;
    }
  }
  return pages;
}

for (const [name, get] of /** @type {const} */ ([['video link', () => video], ['steps-only link', () => stepsOnly]])) {
  test(`print, ${name}: Save as PDF makes a valid multi-page file and no step is split across pages`, async () => {
    const { context, page } = await printPage(get().link, 'dark');
    const m = await measure(page);
    // The PDF is laid out at A4 with 12 mm / 14 mm margins (the page's @page rule), the same box as PAPER.
    const pdf = await page.pdf({ format: 'A4', printBackground: true, margin: { top: '14mm', bottom: '14mm', left: '12mm', right: '12mm' } });
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    const pages = pdfPages(pdf);
    const need = pagesNeeded(m.stepBoxes.map((s) => s.height), PAPER.height, 12);
    expect(pages, 'a 12-step document with pictures runs over several pages').toBeGreaterThanOrEqual(4);
    // With "break-inside: avoid" every step starts on a page at which it fits: never fewer pages than whole blocks
    // need. A picture cut across two pages would let the file be shorter than that.
    expect(pages).toBeGreaterThanOrEqual(need);
    expect(pages).toBeLessThanOrEqual(need + 2);
    await context.close();
  });
}

test('print: with the Transcript tab open the printout still has the steps (video link, JavaScript on, nothing prepared)', async () => {
  const context = await browser.newContext({ viewport: PAPER, colorScheme: 'dark' });
  const page = await context.newPage();
  await page.goto(video.link);
  await expect(page.locator('#panel-steps')).toBeHidden();
  await page.emulateMedia({ media: 'print' });
  await expect(page.locator('#panel-steps')).toBeVisible();
  await expect(page.locator('#panel-transcript')).toBeHidden();
  await context.close();
});

test('the Print button loads the pictures and shows the steps first, then puts the page back', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const page = await context.newPage();
  await page.addInitScript(() => {
    /** @type {any} */ (window).printed = null;
    window.print = () => {
      /** @type {any} */ (window).printed = {
        eager: [...document.querySelectorAll('[data-steps] img')].filter((i) => /** @type {HTMLImageElement} */ (i).loading === 'eager').length,
        loaded: [...document.images].filter((i) => i.complete && i.naturalWidth > 0 && i.closest('[data-steps]')).length,
        stepsHidden: /** @type {HTMLElement} */ (document.getElementById('panel-steps')).hidden,
      };
    };
  });
  await page.goto(video.link);
  await expect(page.locator('#panel-steps')).toBeHidden(); // the Transcript tab is open
  const button = page.getByRole('button', { name: 'Print or save as PDF' });
  await expect(button).toBeVisible();
  await button.click();
  await page.waitForFunction(() => /** @type {any} */ (window).printed !== null);
  expect(await page.evaluate(() => /** @type {any} */ (window).printed)).toEqual({ eager: 12, loaded: 12, stepsHidden: false });
  await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
  await expect(page.locator('#panel-steps')).toBeHidden();
  expect(await page.evaluate(() => [...document.querySelectorAll('[data-steps] img')].every((i) => /** @type {HTMLImageElement} */ (i).loading === 'lazy'))).toBe(true);
  await context.close();
});

test('chapters: the list is reachable by keyboard, a click seeks and plays, the current chapter is marked', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const page = await context.newPage();
  /** @type {string[]} */
  const problems = [];
  page.on('console', (m) => m.type() === 'error' && problems.push(m.text()));
  await page.goto(video.link);
  await page.locator('video').evaluate((v) => {
    const el = /** @type {HTMLVideoElement} */ (v);
    return el.readyState >= 1 ? true : new Promise((r) => el.addEventListener('loadedmetadata', () => r(true), { once: true }));
  });
  const chapters = page.getByRole('navigation').getByRole('link');
  await expect(chapters).toHaveCount(3);
  await expect(page.getByRole('heading', { name: 'Chapters', level: 2 })).toBeVisible();
  // Tab from the top of the page reaches the third chapter in a handful of presses.
  await page.locator('body').click({ position: { x: 5, y: 5 } });
  let reached = false;
  for (let i = 0; i < 40 && !reached; i++) {
    await page.keyboard.press('Tab');
    reached = await page.evaluate(() => document.activeElement?.hasAttribute('data-chapter') ?? false);
  }
  expect(reached).toBe(true);
  // Chapter 2 starts at step 5 (500 + 4 x 900 = 4100 ms) minus a second.
  await chapters.nth(1).click();
  await expect.poll(() => page.locator('video').evaluate((v) => /** @type {HTMLVideoElement} */ (v).currentTime)).toBeGreaterThan(3.0);
  await expect(chapters.nth(1)).toHaveAttribute('aria-current', 'time');
  expect(new URL(page.url()).hash).toBe('');
  // The generated chapters file is what the track points at.
  const vtt = await (await fetch(`${video.link}/chapters.vtt`)).text();
  expect(vtt).toContain('00:00:03.100 --> 00:00:06.700');
  expect(problems).toEqual([]);
  await context.close();
});

test('a video the server removed: the steps page with the notice, no player', async () => {
  const gone = await publishVideo(server, { webm: webmFile, durationMs: 12000, steps: false, allowDownload: true });
  await sendSteps(gone.id, await twelveSteps('Set up the thing'), pictures);
  // The page reads the row the server's cleanup writes; set it the way that cleanup does (the column
  // belongs to a later migration, so this test adds it when the server in this checkout lacks it).
  try {
    await server.db.exec('ALTER TABLE videos ADD COLUMN media_removed_at INTEGER');
  } catch {
    // already there
  }
  await server.db.exec(`UPDATE videos SET media_removed_at = ${Date.now()}, media_key = NULL WHERE id = '${gone.id}'`);
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const page = await context.newPage();
  await page.goto(gone.link);
  await expect(page.getByText('The video was removed to save space. The steps are below.')).toBeVisible();
  await expect(page.locator('video')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Download', exact: true })).toHaveCount(0);
  await expect(page.locator('.n-step')).toHaveCount(12);
  await expect(page.getByRole('heading', { name: 'Part 2: Set up', level: 3 })).toBeVisible();
  await context.close();
});
