// @ts-check
/**
 * Steps captures as a person makes them: press Finish (Stop) on the page's pill and do nothing else.
 * No test here asks for the jobs (`sw/kick`): that would hide a step that is never sent. The real
 * server code answers (`server/test/node-host.js`), so "the link works" is what a visitor sees.
 */

import { startFakeServer } from './fake-server.mjs';
import { expect, test } from './fixtures.js';
import { realClick } from './page-harness.js';
import { ask, configureServer, openSender, tabIdOf, tabOptions, videoRecord, waitForRec } from './recorder-driver.js';
import { delay, pollUntil } from './util.js';

test.use({ extraBrowserArgs: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });

/** @typedef {import('@playwright/test').Page} Page */

/** @returns {Promise<any>} The server's test host (loaded by URL: it has its own type checks). */
async function startServer() {
  const { startTestServer } = await import(String(new URL('../server/test/node-host.js', import.meta.url)));
  return startTestServer({ port: 0 });
}

/** @param {boolean} mic */
const stepsOptions = (mic) => ({
  kind: 'steps', source: null, camera: false, cameraDeviceId: null, mic, micDeviceId: null,
  tabAudio: false, captureSteps: true, quality: 'standard', countdown: false, keepHere: false,
});

/** @param {Page} popup @param {string} videoId @returns {Promise<Record<string, any>[]>} */
const readSteps = (popup, videoId) =>
  popup.evaluate(async (id) => (await import(chrome.runtime.getURL('src/store/db.js'))).getSteps(id), videoId);

/** @param {Page} popup @param {string} videoId @returns {Promise<string>} */
const readJobs = (popup, videoId) =>
  popup.evaluate(async (id) => JSON.stringify((await (await import(chrome.runtime.getURL('src/store/db.js'))).listJobs(id)).map((/** @type {any} */ j) => [j.type, j.state, j.error?.code])), videoId);

/**
 * @param {{ context: import('@playwright/test').BrowserContext, extensionId: string, serviceWorker: import('@playwright/test').Worker }} f
 * @param {(t: { server: any, page: Page, popup: Page, record: (mic: boolean, options?: Record<string, unknown>) => Promise<string>, stop: () => Promise<void>, act: () => Promise<void> }) => Promise<void>} body
 */
async function withCapture({ context, extensionId, serviceWorker }, body) {
  const server = await startServer();
  const pages = await startFakeServer();
  try {
    const page = await context.newPage();
    await page.setViewportSize({ width: 1280, height: 720 });
    const url = `${pages.origin}/pages/login.html`;
    await page.goto(url);
    const tabId = await tabIdOf(serviceWorker, url);
    const popup = await openSender(context, extensionId, 'popup');
    await configureServer(popup, server);
    const pill = () => page.frames().find((f) => f.url().includes('pill.html'));
    await body({
      server,
      page,
      popup,
      async record(mic, options = stepsOptions(mic)) {
        const { videoId } = await ask(popup, 'sw', 'sw/rec-start', { options, tabId, streamId: null });
        const rec = await waitForRec(popup, (r) => r?.state === 'recording' && r.server !== 'connecting', 'recording');
        expect(rec?.micOn).toBe(mic);
        await page.bringToFront();
        await pollUntil(pill, { message: 'pill' });
        await delay(800);
        return videoId;
      },
      async act() {
        await page.locator('#note').click();
        await page.keyboard.type('Silver otter');
        await delay(700);
        await page.locator('#login').click();
        await delay(900);
      },
      async stop() {
        const frame = /** @type {import('@playwright/test').Frame} */ (pill());
        // A video's pill shrinks to a dot after a while; it opens under the pointer.
        const box = await frame.locator('body').boundingBox();
        if (box) await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 4 });
        await realClick(page, frame.getByRole('button', { name: /^(Finish|Stop recording.*)$/ }).filter({ visible: true }));
        await waitForRec(popup, (r) => r === null, 'idle');
      },
    });
  } finally {
    await server.stop();
    await pages.stop();
  }
}

/** @param {string} link @returns {Promise<boolean>} True when a visitor sees the steps. */
async function works(link) {
  const res = await fetch(link).catch(() => null);
  return res !== null && res.ok && (await res.text()).includes('Silver otter');
}

/**
 * Follows the review page that opened at Stop until the link works. It must never say "Sent" before.
 * @param {import('@playwright/test').BrowserContext} context
 * @param {Page} popup
 * @param {string} videoId
 * @param {number} timeoutMs
 * @returns {Promise<string>} The link.
 */
async function linkWorks(context, popup, videoId, timeoutMs) {
  const review = await pollUntil(() => context.pages().find((p) => p.url().includes(`review.html?id=${videoId}`)), { message: 'review tab' });
  let jobs = '';
  /** What the page said while the link did not work. */
  const early = new Set();
  const link = await pollUntil(
    async () => {
      const said = await review.locator('.rv-status').innerText({ timeout: 5000 }).catch(() => '');
      const at = /** @type {string} */ ((await videoRecord(popup, videoId))?.['remote']?.link ?? '');
      const ok = at !== '' && (await works(at));
      if (!ok) early.add(said);
      jobs = await readJobs(popup, videoId);
      return ok ? at : null;
    },
    { timeoutMs, intervalMs: 100, message: () => `the link to work (jobs ${jobs})` },
  );
  expect([...early].filter((said) => /\bSent\b/.test(said)), '"Sent" before the link works').toEqual([]);
  await expect(review.locator('.rv-status')).toContainText('Sent', { timeout: 10_000 });
  return link;
}

test('Stop sends the steps by itself (no narration)', async ({ context, extensionId, serviceWorker }) => {
  test.setTimeout(90_000);
  await withCapture({ context, extensionId, serviceWorker }, async ({ popup, record, act, stop }) => {
    const videoId = await record(false);
    await act();
    await stop();
    await linkWorks(context, popup, videoId, 15_000);
  });
});

test('Stop sends the steps first, and the transcript follows by itself (narration)', async ({ context, extensionId, serviceWorker }) => {
  test.setTimeout(90_000);
  await withCapture({ context, extensionId, serviceWorker }, async ({ popup, record, act, stop }) => {
    const videoId = await record(true);
    await act();
    await stop();
    const link = await linkWorks(context, popup, videoId, 15_000);
    await pollUntil(async () => (await fetch(`${link}/transcript.json`)).ok, { timeoutMs: 20_000, message: 'the transcript' });
    await pollUntil(async () => (await (await fetch(`${link}/pattern.json`)).json()).steps.some((/** @type {any} */ s) => s.said), { timeoutMs: 20_000, message: 'the narration on a step' });
  });
});

test('Stop sends the steps when the daily transcript allowance is used up', async ({ context, extensionId, serviceWorker }) => {
  test.setTimeout(90_000);
  await withCapture({ context, extensionId, serviceWorker }, async ({ server, popup, record, act, stop }) => {
    server.setAiLimit(true);
    const videoId = await record(true);
    await act();
    await stop();
    const link = await linkWorks(context, popup, videoId, 15_000);
    await pollUntil(async () => (await readJobs(popup, videoId)).includes('E_AI_LIMIT'), { message: 'the transcript to wait for its limit' });
    expect((await fetch(`${link}/transcript.json`)).status).toBe(404);
  });
});

for (const mic of [false, true]) {
  test(`the server goes away before Stop and comes back: the steps are sent (${mic ? 'narration' : 'no narration'})`, async ({ context, extensionId, serviceWorker }) => {
    test.setTimeout(150_000);
    await withCapture({ context, extensionId, serviceWorker }, async ({ server, popup, record, act, stop }) => {
      const videoId = await record(mic);
      await act();
      await server.setOffline(true);
      await stop();
      const review = await pollUntil(() => context.pages().find((p) => p.url().includes(`review.html?id=${videoId}`)), { message: 'review tab' });
      await delay(3000);
      expect(await review.locator('.rv-status').innerText()).not.toMatch(/\bSent\b/);
      await server.setOffline(false);
      await linkWorks(context, popup, videoId, 90_000);
    });
  });
}

test('the server is away from the start: steps without narration are sent when it is back', async ({ context, extensionId, serviceWorker }) => {
  test.setTimeout(150_000);
  await withCapture({ context, extensionId, serviceWorker }, async ({ server, popup, record, act, stop }) => {
    await server.setOffline(true);
    const videoId = await record(false);
    await act();
    await stop();
    await delay(1000);
    await server.setOffline(false);
    await linkWorks(context, popup, videoId, 90_000);
  });
});

test('a capture that 0.3.0 left unsent goes out when Shuttle is updated', async ({ context, extensionId, serviceWorker }) => {
  test.setTimeout(120_000);
  await withCapture({ context, extensionId, serviceWorker }, async ({ server, popup, record, act, stop }) => {
    const videoId = await record(false);
    await act();
    await server.setOffline(true);
    await stop();
    for (const p of context.pages()) if (p.url().includes('review.html')) await p.close();
    // As 0.3.0 left it: a link, steps, and no job. The document is closed.
    await serviceWorker.evaluate(() => chrome.offscreen.closeDocument());
    await popup.evaluate(async (id) => {
      const db = await import(chrome.runtime.getURL('src/store/db.js'));
      for (const job of await db.listJobs(id)) await db.deleteJob(job.id);
    }, videoId);
    await server.setOffline(false);
    const link = (await videoRecord(popup, videoId))?.['remote'].link;
    expect(await works(link)).toBe(false);
    await serviceWorker.evaluate(() => /** @type {any} */ (chrome.runtime.onInstalled).dispatch({ reason: 'update', previousVersion: '0.3.0' }));
    await pollUntil(() => works(link), { timeoutMs: 20_000, message: 'the old capture on its link' });
  });
});

/** @param {any} server @param {string} videoId @returns {Promise<string[]>} The files on the server. */
const filesOf = async (server, videoId) => {
  const prefix = `videos/${videoId}/files/`;
  return (await server.r2.list({ prefix })).objects.map((/** @type {{ key: string }} */ o) => o.key.slice(prefix.length)).sort();
};

for (const left of /** @type {const} */ ([1, 0])) {
  for (const old of [false, true]) {
    test(`a first send that dropped half-way, then steps deleted (${left} left${old ? ', dropped in 0.3.0' : ''}): nothing of them stays on the link`, async ({ context, extensionId, serviceWorker }) => {
      test.setTimeout(120_000);
      await withCapture({ context, extensionId, serviceWorker }, async ({ server, page, popup, record, stop }) => {
        const videoId = await record(false);
        for (const id of ['email', 'note', 'login', 'login']) {
          await page.locator(`#${id}`).click();
          if (id !== 'login') await page.keyboard.type('Silver otter');
          await delay(900);
        }
        server.setBroken(/step-04/);
        await stop();
        await pollUntil(async () => (await filesOf(server, videoId)).includes('steps/step-03.webp'), { timeoutMs: 15_000, message: 'three pictures sent' });
        await pollUntil(async () => /"publish","pending","E_/.test(await readJobs(popup, videoId)), { timeoutMs: 30_000, intervalMs: 20, message: 'the send to give up for now' });
        expect((await videoRecord(popup, videoId))?.['remote'].sentSteps, 'the link does not work yet').toBeUndefined();
        await popup.evaluate(async ({ id, keep, old }) => {
          const db = await import(chrome.runtime.getURL('src/store/db.js'));
          for (const s of (await db.getSteps(id)).slice(keep)) await db.deleteStep(s.id);
          await db.updateVideo(id, (/** @type {any} */ r) => {
            const { triedSteps, ...remote } = r.remote;
            return { ...r, patternVersion: r.patternVersion + 1, remote: old ? remote : r.remote };
          });
        }, { id: videoId, keep: left, old });
        server.setBroken(null);
        await ask(popup, 'sw', 'sw/kick', { videoId });
        await pollUntil(async () => (await videoRecord(popup, videoId))?.['remote'].sentSteps === left, { timeoutMs: 60_000, message: 'the next send' });
        expect(await filesOf(server, videoId)).toEqual(left === 1 ? ['ai.md', 'pattern.json', 'pattern.md', 'steps/step-01.webp'] : []);
      });
    });
  }
}

test('steps made right before Stop are all kept, in order and with the time they were made', async ({ context, extensionId, serviceWorker }) => {
  test.setTimeout(90_000);
  await withCapture({ context, extensionId, serviceWorker }, async ({ page, popup, record }) => {
    const videoId = await record(false);
    const rec = /** @type {any} */ (await waitForRec(popup, (r) => r?.state === 'recording', 'recording'));
    await page.locator('#email').click();
    await page.keyboard.type('a@b.co');
    await page.locator('#note').click();
    await page.keyboard.type('Silver otter');
    await page.locator('#login').click();
    // The page has sent them; the service worker still takes their pictures.
    await delay(60);
    const stopped = Date.now();
    await ask(popup, 'offscreen', 'off/command', { sessionId: rec.sessionId, command: 'stop', reason: 'stopped' });
    expect(Date.now() - stopped).toBeLessThan(6000);
    await waitForRec(popup, (r) => r === null, 'idle');
    const steps = await readSteps(popup, videoId);
    expect(steps.map((s) => [s['action'], s['target']?.name])).toEqual([['type', 'Email'], ['type', 'Note'], ['click', 'Log in']]);
    const { durationMs } = /** @type {any} */ (await videoRecord(popup, videoId));
    for (const s of steps) expect(Math.max(s['timestampMs'], s['shotMs'] ?? 0)).toBeLessThanOrEqual(Math.ceil(durationMs));
  });
});

test('a typed step has the time when typing in the field began, also across a pause', async ({ context, extensionId, serviceWorker }) => {
  test.setTimeout(90_000);
  await withCapture({ context, extensionId, serviceWorker }, async ({ page, popup, record, stop }) => {
    const videoId = await record(false);
    const rec = /** @type {any} */ (await waitForRec(popup, (r) => r?.state === 'recording', 'recording'));
    const clock = () => Date.now() - rec.startedAt;
    const command = (/** @type {string} */ c) => ask(popup, 'offscreen', 'off/command', { sessionId: rec.sessionId, command: c, reason: null });
    // Clicked, thought about, typed, then left much later.
    await page.locator('#note').click();
    await delay(1500);
    const typedAt = clock();
    await page.keyboard.type('Silver otter');
    await delay(4000);
    await page.locator('#email').click();
    // Text put in at once (a paste), then a pause before the field is left.
    await delay(500);
    const pastedAt = clock();
    await page.keyboard.insertText('team notes');
    await delay(1000);
    const pausedAt = Date.now();
    await command('pause');
    await delay(3000);
    await command('resume');
    const paused = Date.now() - pausedAt;
    await delay(1000);
    // Typed and taken back: no step, and its time is not kept for the next typing.
    await page.locator('#note').click();
    await page.keyboard.type('x');
    await page.keyboard.press('Backspace');
    await page.locator('#login').click();
    await delay(1500);
    await page.locator('#note').click();
    const againAt = clock() - paused;
    await page.keyboard.type('!');
    await delay(1500);
    await page.locator('#login').click();
    await delay(900);
    await stop();
    const steps = await readSteps(popup, videoId);
    expect(steps.map((s) => s['action'])).toEqual(['type', 'type', 'click', 'type', 'click']);
    const [note, email, , again] = /** @type {any[]} */ (steps);
    for (const [step, at, held] of [[note, typedAt, 4000], [email, pastedAt, 2000], [again, againAt, 1500]]) {
      expect(Math.abs(step.timestampMs - at), `${step.value}: ${step.timestampMs}, typed at ${at}`).toBeLessThan(400);
      expect(step.doneMs - step.timestampMs).toBeLessThan(400);
      expect(step.leftMs - step.timestampMs).toBeGreaterThan(held - 300);
      expect(step.leftMs - step.timestampMs).toBeLessThan(held + 1500);
    }
    const times = steps.map((s) => s['timestampMs']);
    expect(times).toEqual([...times].sort((a, b) => a - b));
  });
});

test('0.3.0 left it unsent, but its link is turned off: nothing goes out by itself', async ({ context, extensionId, serviceWorker }) => {
  test.setTimeout(120_000);
  await withCapture({ context, extensionId, serviceWorker }, async ({ server, popup, record, act, stop }) => {
    const videoId = await record(false);
    await act();
    await server.setOffline(true);
    await stop();
    for (const p of context.pages()) if (p.url().includes('review.html')) await p.close();
    await serviceWorker.evaluate(() => chrome.offscreen.closeDocument());
    await popup.evaluate(async (id) => {
      const db = await import(chrome.runtime.getURL('src/store/db.js'));
      for (const job of await db.listJobs(id)) await db.deleteJob(job.id);
      await db.updateVideo(id, (/** @type {any} */ r) => ({ ...r, remote: { ...r.remote, revoked: true } }));
    }, videoId);
    await server.setOffline(false);
    await serviceWorker.evaluate(() => /** @type {any} */ (chrome.runtime.onInstalled).dispatch({ reason: 'update', previousVersion: '0.3.0' }));
    await ask(popup, 'sw', 'sw/ensure-offscreen');
    await delay(4000);
    expect(await readJobs(popup, videoId)).toBe('[]');
    expect(server.requests.filter((/** @type {any} */ r) => JSON.stringify(r).includes('/files/'))).toEqual([]);
  });
});

// Tab capture does not work with the fake microphone's browser switches.
test.describe('without a fake microphone', () => {
  test.use({ extraBrowserArgs: [] });

  for (const kind of ['steps', 'video']) {
    test(`recorded without a server, then a crash: a server that is connected later gets nothing by itself (${kind})`, async ({ context, extensionId, serviceWorker }) => {
      test.setTimeout(120_000);
      await withCapture({ context, extensionId, serviceWorker }, async ({ server, popup, record, act }) => {
        await popup.evaluate(async () => {
          await chrome.storage.local.remove('server');
          const db = await import(chrome.runtime.getURL('src/store/db.js'));
          for (const name of ['ownerKey', 'serverOrigin']) await db.deleteSecret(name);
        });
        const videoId = await record(false, kind === 'steps' ? stepsOptions(false) : tabOptions({ captureSteps: true, mic: false }));
        await act();
        await delay(1500);
        await serviceWorker.evaluate(() => chrome.offscreen.closeDocument());
        await configureServer(popup, server);
        await ask(popup, 'sw', 'sw/ensure-offscreen');
        await pollUntil(async () => (await videoRecord(popup, videoId))?.['state'] === 'recovered', { timeoutMs: 20_000, message: 'recovered' });
        await delay(4000);
        expect(await readJobs(popup, videoId)).not.toMatch(/create-remote|publish|transcribe|stitch/);
        expect((await videoRecord(popup, videoId))?.['remote']).toBeNull();
        expect(await server.db.prepare('SELECT id FROM videos').first()).toBeFalsy();
      });
    });
  }

  test('a cut takes the picture and the page title of its moment off the link; the typed step stays', async ({ context, extensionId, serviceWorker }) => {
    test.setTimeout(150_000);
    await withCapture({ context, extensionId, serviceWorker }, async ({ page, popup, record, stop }) => {
      const videoId = await record(false, tabOptions({ captureSteps: true, mic: false }));
      await page.locator('#note').click();
      await page.keyboard.type('Silver otter');
      await delay(2500);
      // Something private shows up; the field is left (and its picture taken) while it is there.
      await page.evaluate(() => {
        document.title = 'Message from Zebulon';
      });
      await delay(500);
      await page.locator('#email').click();
      await delay(2500);
      await page.evaluate(() => {
        document.title = 'Log in';
      });
      await page.locator('#login').click();
      await delay(900);
      await stop();
      const link = (await videoRecord(popup, videoId))?.['remote'].link;
      const pattern = async () => (await fetch(`${link}/pattern.json`)).json().catch(() => null);
      const shot = async () => (await fetch(`${link}/steps%2Fstep-01.webp`)).status;
      await pollUntil(async () => (await pattern())?.steps.length === 2 && (await shot()) === 200, { timeoutMs: 40_000, message: 'the whole capture on its link' });
      const typed = /** @type {any} */ ((await readSteps(popup, videoId))[0]);
      // The cut, saved as the review page saves it (it asks for the jobs with `sw/kick`).
      await popup.evaluate(async ({ id, at }) => {
        const db = await import(chrome.runtime.getURL('src/store/db.js'));
        await db.updateVideo(id, (/** @type {any} */ r) => ({ ...r, edits: { trimStartMs: 0, trimEndMs: null, cuts: [{ startMs: at - 700, endMs: at + 1500 }] }, editsVersion: r.editsVersion + 1 }));
      }, { id: videoId, at: typed.leftMs ?? typed.timestampMs });
      await ask(popup, 'sw', 'sw/kick', { videoId });
      const after = await pollUntil(async () => {
        const p = await pattern();
        return p?.steps[0]?.screenshot === null ? p : null;
      }, { timeoutMs: 60_000, message: 'the Pattern without the picture' });
      expect(after.steps.map((/** @type {any} */ s) => s.value)).toEqual(['Silver otter', null]);
      expect(after.steps[1].screenshot).toBe('steps/step-02.webp');
      expect(JSON.stringify(after)).not.toContain('Zebulon');
      await pollUntil(async () => (await shot()) === 404, { timeoutMs: 20_000, message: 'the picture gone from the server' });
    });
  });
});
