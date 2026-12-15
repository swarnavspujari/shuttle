// @ts-check
/**
 * Sections, notes and narration in the Pattern (pattern-format 1.2), end to end against the real
 * server code (`server/test/node-host.js`): record a tab with steps while the server's transcript
 * is held back (the daily limit), add a note and a section heading on the Steps tab, and see them
 * in the link's pattern.json, pattern.md and ai.md. Then let the transcript through: it is stitched
 * after the Pattern was published, and the served files get `said` (the publish job sends them
 * again), while the transcript section of ai.md no longer repeats the attached words.
 */

import { startFakeServer } from './fake-server.mjs';
import { expect, test } from './fixtures.js';
import { ask, configureServer, openSender, tabIdOf, waitForRec } from './recorder-driver.js';
import { delay, pollUntil } from './util.js';

const NOTE = 'Wait for the page to finish loading.';
const SECTION = 'Sign in';

/** @returns {Promise<any>} The server's test host. */
async function startServer() {
  const { startTestServer } = await import(String(new URL('../server/test/node-host.js', import.meta.url)));
  return startTestServer({ port: 0 });
}

test('a note and a section reach the link; narration that arrives after publishing follows', async ({ context, extensionId, serviceWorker }) => {
  test.setTimeout(240_000);
  const server = await startServer();
  const pages = await startFakeServer();
  try {
    // The transcript waits for the daily limit to lift, so the Pattern is published without it.
    server.setAiLimit(true);
    const popup = await openSender(context, extensionId, 'popup');
    await configureServer(popup, server);
    await popup.evaluate(async () => {
      const { saveSettings } = await import(chrome.runtime.getURL('src/shared/settings.js'));
      await saveSettings({ source: 'tab', cameraOn: false, micOn: false, tabAudio: true, captureSteps: true, countdown: false, copyLinkOnStop: false });
    });

    // --- record three steps ---
    const page = await context.newPage();
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto(`${pages.origin}/pages/login.html`);
    const tabId = await tabIdOf(serviceWorker, `${pages.origin}/pages/login.html`);
    const options = await popup.evaluate(async () => {
      const s = await import(chrome.runtime.getURL('src/shared/settings.js'));
      return s.toRecOptions(await s.loadSettings(), 'video');
    });
    const { sessionId, videoId } = await ask(popup, 'sw', 'sw/rec-start', { options, tabId, streamId: null });
    const started = /** @type {Record<string, any>} */ (await waitForRec(popup, (r) => r?.state === 'recording' && r.server === 'sending', 'recording and sending'));
    const link = String(started.link).replace(/\/$/, '');
    await pollUntil(() => page.frames().some((f) => f.url().includes('pill.html')), { message: 'pill' });
    await delay(600);
    await page.locator('#note').click();
    await page.keyboard.type('Ship it on Monday');
    await delay(500);
    await page.locator('#password').click();
    await page.keyboard.type('hunter22secret');
    await delay(500);
    await page.locator('#login').click();
    await delay(600);
    await page.goto(`${pages.origin}/pages/bucket.html`);
    await waitForRec(popup, (r) => (r?.stepCount ?? 0) >= 4, 'four steps (with the navigation)', 15_000);
    await delay(1500);
    await ask(popup, 'offscreen', 'off/command', { sessionId, command: 'stop', reason: 'stopped' });
    await waitForRec(popup, (r) => r === null, 'idle');

    /** @param {string} name @returns {Promise<string|null>} */
    const fetchText = async (name) => {
      const r = await popup.request.get(`${link}/${name}`);
      return r.ok() ? r.text() : null;
    };
    // The Pattern is on the server, without notes, sections or narration.
    const first = JSON.parse(/** @type {string} */ (await pollUntil(async () => {
      const t = await fetchText('pattern.json');
      return t && JSON.parse(t).steps.length >= 3 ? t : null;
    }, { timeoutMs: 60_000, message: 'pattern.json on the server' })));
    for (const s of first.steps) expect(Object.keys(s).filter((k) => ['section', 'note', 'said'].includes(k))).toEqual([]);
    const plainAi = /** @type {string} */ (await pollUntil(() => fetchText('ai.md'), { message: 'ai.md' }));
    expect(plainAi).not.toContain('\n7. "Section"');

    // --- the Steps tab: a note on step 1 and a heading above it ---
    const review = await pollUntil(() => context.pages().find((p) => p.url().includes(`review.html?id=${videoId}`)), { message: 'review tab' });
    await review.bringToFront();
    await review.getByRole('tab', { name: /Steps/ }).click();
    const steps = review.locator('.rv-step');
    await expect(steps.first()).toBeVisible();
    await steps.nth(0).locator('.rv-step-toggle').click();
    const note = review.getByRole('textbox', { name: 'Note', exact: true });
    await note.fill(NOTE);
    await expect(review.locator('.rv-note-count')).toBeHidden();
    await note.fill('x'.repeat(460));
    await expect(review.locator('.rv-note-count')).toHaveText('460 of 500 characters');
    // Something that looks private is flagged, never blocked.
    await note.fill('password: hunter2');
    await expect(review.getByRole('status').filter({ hasText: 'may have something private' })).toBeVisible();
    await note.fill(NOTE);
    await expect(review.getByRole('status').filter({ hasText: 'may have something private' })).toHaveCount(0);
    await note.press('Tab');
    await expect(review.getByText('Note saved')).toBeAttached();

    await review.getByRole('button', { name: 'Add section above' }).click();
    const heading = review.getByRole('textbox', { name: 'Section heading above step 1' });
    await expect(heading).toBeFocused();
    await heading.fill(SECTION);
    // Alt+Arrow in the field moves nothing (it reorders steps only outside a text field).
    await heading.press('Alt+ArrowDown');
    await expect(heading).toBeFocused();
    await expect(heading).toHaveValue(SECTION);
    await heading.press('Enter');
    await expect(review.getByRole('button', { name: 'Add section above' })).toHaveCount(0);
    await expect(review.getByRole('button', { name: 'Remove the section heading above step 1' })).toBeVisible();
    // The heading is also on a collapsed card.
    await steps.nth(0).locator('.rv-step-toggle').click();
    await expect(review.getByRole('textbox', { name: 'Section heading above step 1' })).toHaveValue(SECTION);

    // --- the link follows: pattern.json, pattern.md, ai.md ---
    const pattern = JSON.parse(/** @type {string} */ (await pollUntil(async () => {
      const t = await fetchText('pattern.json');
      return t && JSON.parse(t).steps[0]?.note === NOTE && JSON.parse(t).steps[0]?.section === SECTION ? t : null;
    }, { timeoutMs: 60_000, message: 'pattern.json with the note and the section' })));
    expect(Object.keys(pattern.steps[0]).slice(-3)).toEqual(['edited', 'section', 'note']);
    expect(pattern.steps[1].note).toBeUndefined();
    const md = /** @type {string} */ (await fetchText('pattern.md'));
    expect(md).toContain(`\n## Section: ${SECTION}\n\n## 1. `);
    expect(md).toContain(`> Note: ${NOTE}`);
    const ai = /** @type {string} */ (await pollUntil(async () => {
      const t = await fetchText('ai.md');
      return t && t.includes(`### Section: ${SECTION}\n\n### Step 1:`) ? t : null;
    }, { timeoutMs: 30_000, message: 'ai.md with the section' }));
    expect(ai).toContain(`- Note: ${NOTE}`);
    expect(ai).toContain('\n7. "Section" headings, "Note" lines and "Author said" lines');

    // --- the transcript arrives after the Pattern was published ---
    expect(await fetchText('transcript.json')).toBeNull();
    server.setAiLimit(false);
    await ask(review, 'sw', 'sw/retry', { videoId, job: 'transcribe' });
    const said = JSON.parse(/** @type {string} */ (await pollUntil(async () => {
      const t = await fetchText('pattern.json');
      return t && JSON.parse(t).steps.some((/** @type {any} */ s) => typeof s.said === 'string') ? t : null;
    }, { timeoutMs: 90_000, message: 'pattern.json with said after the transcript was stitched' })));
    const spoken = said.steps.map((/** @type {any} */ s) => s.said).filter(Boolean).join(' ');
    expect(spoken).toContain('So today I am going to show you.');
    // The note and the section are still there, and the Pattern is still valid for the server's reader.
    expect(said.steps[0].note).toBe(NOTE);
    expect(said.steps[0].section).toBe(SECTION);
    const md2 = /** @type {string} */ (await pollUntil(async () => {
      const t = await fetchText('pattern.md');
      return t && t.includes('> Said: ') ? t : null;
    }, { message: 'pattern.md with Said' }));
    expect(md2).toContain('So today I am going to show you.');
    const ai2 = /** @type {string} */ (await pollUntil(async () => {
      const t = await fetchText('ai.md');
      return t && t.includes('- Author said: ') ? t : null;
    }, { message: 'ai.md with Author said' }));
    // What a step has is not repeated in the transcript section.
    for (const s of said.steps) {
      if (!s.said) continue;
      for (const cue of ['So today I am going to show you.', 'First, open the R2 page.']) {
        if (s.said.includes(cue)) expect(ai2.split('## Transcript')[1] ?? '').not.toContain(cue);
      }
    }
  } finally {
    await pages.stop();
    await server.stop();
  }
});
