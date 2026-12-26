// @ts-check
/**
 * "Keep on this computer" and "Remove from server, keep here", as a person does them: the popup's
 * own choice and Record button, Stop on the page's pill, the menus and dialogs. No test sends a
 * message that would run jobs (`sw/kick`, `sw/send`): only a click may. The real server code
 * answers (`server/test/node-host.js`) and logs every request, so "nothing was sent" means that it
 * received no request at all, of any kind, from Record on.
 */

import { startFakeServer } from './fake-server.mjs';
import { expect, test } from './fixtures.js';
import { realClick } from './page-harness.js';
import { ask, configureServer, openSender, tabIdOf, videoRecord, waitForRec } from './recorder-driver.js';
import { delay, pollUntil } from './util.js';

// The fake microphone (steps) and tab capture (video) need different browser switches.
const FAKE_MIC = ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'];
test.use({ extraBrowserArgs: ['--autoplay-policy=no-user-gesture-required'] });

/** @typedef {import('@playwright/test').Page} Page */
/** @typedef {import('@playwright/test').BrowserContext} BrowserContext */

/** @returns {Promise<any>} */
async function startServer() {
  const { startTestServer } = await import(String(new URL('../server/test/node-host.js', import.meta.url)));
  return startTestServer({ port: 0 });
}

/** @param {Page} page @param {string} videoId @returns {Promise<{ steps: any[], jobs: any[], segments: any[], files: string[] }>} */
const local = (page, videoId) =>
  page.evaluate(async (id) => {
    const db = await import(chrome.runtime.getURL('src/store/db.js'));
    const opfs = await import(chrome.runtime.getURL('src/store/opfs.js'));
    const steps = await db.getSteps(id);
    const names = ['original', 'final.webm', 'final.mp4', 'poster.webp', ...steps.filter((/** @type {any} */ s) => s.shotFile).map((/** @type {any} */ s) => `steps/${s.shotFile}`)];
    const files = [];
    for (const n of names) if (await opfs.getFile(id, n)) files.push(n);
    return { steps, jobs: await db.listJobs(id), segments: await db.getSegments(id), files };
  }, videoId);

/** @param {any} server @returns {string[]} Every request it received (the headers hold the key: never printed). */
const asked = (server) => server.requests.map((/** @type {any} */ r) => `${r.method} ${r.path}`);

/** @param {any} server @param {string} videoId Everything the server holds about one video. */
async function onServer(server, videoId) {
  /** @type {string[]} */
  const found = [];
  const tables = await server.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all();
  for (const { name } of tables.results) {
    const rows = await server.db.prepare(`SELECT * FROM "${name}"`).all();
    for (const row of rows.results) if (JSON.stringify(row).includes(videoId)) found.push(`row in ${name}`);
  }
  for (const o of (await server.r2.list({ prefix: '' })).objects) if (o.key.includes(videoId)) found.push(o.key);
  return found;
}

/**
 * @param {{ context: BrowserContext, extensionId: string, serviceWorker: import('@playwright/test').Worker }} f
 * @param {(t: Awaited<ReturnType<typeof tools>>) => Promise<void>} body
 */
async function withShuttle(f, body) {
  const server = await startServer();
  const pages = await startFakeServer();
  try {
    await body(await tools(f, server, pages));
  } finally {
    await server.stop();
    await pages.stop();
  }
}

/**
 * @param {{ context: BrowserContext, extensionId: string, serviceWorker: import('@playwright/test').Worker }} f
 * @param {any} server
 * @param {import('./fake-server.mjs').FakeServer} pages
 */
async function tools({ context, extensionId, serviceWorker }, server, pages) {
  const url = `${pages.origin}/pages/login.html`;
  const page = await context.newPage();
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto(url);
  const tabId = await tabIdOf(serviceWorker, url);
  // Reads the state; it never starts anything.
  const probe = await openSender(context, extensionId, 'popup');
  await configureServer(probe, server);
  await probe.evaluate(async () => {
    const { saveSettings } = await import(chrome.runtime.getURL('src/shared/settings.js'));
    await saveSettings({ source: 'tab', cameraOn: false, micOn: true, tabAudio: true, captureSteps: true, countdown: false, allSitesAsked: true });
  });
  await context.addInitScript((tab) => {
    if (location.pathname.endsWith('/popup/popup.html')) /** @type {any} */ (chrome.tabs).query = async () => [tab];
  }, { id: tabId, windowId: 1, title: 'Login', url });
  const pill = () => page.frames().find((x) => x.url().includes('pill.html'));

  return {
    server, page, probe, context, extensionId, serviceWorker,
    /**
     * The popup in a small window of its own, so the page to record stays in view as it does under
     * the real one; the "active tab" it sees is that page.
     */
    async popup() {
      await page.bringToFront();
      const opened = context.waitForEvent('page');
      await probe.evaluate(() => chrome.windows.create({ url: chrome.runtime.getURL('src/popup/popup.html'), type: 'popup', width: 380, height: 660 }).then(() => undefined));
      const popup = await opened;
      await popup.locator('#pop-record').waitFor();
      return popup;
    },
    /** @param {Page} popup @returns {Promise<string>} The video id. */
    async record(popup) {
      await popup.locator('#pop-record').click();
      const rec = await waitForRec(probe, (r) => r?.state === 'recording' && r.server !== 'connecting', 'recording', 20_000).catch(async (e) => {
        console.log('POPUP', await popup.locator('body').innerText().catch(String), await probe.evaluate(() => chrome.storage.session.get()));
        throw e;
      });
      await page.bringToFront();
      await pollUntil(pill, { message: 'pill' });
      await delay(1500);
      return /** @type {string} */ (rec?.videoId);
    },
    async act() {
      await page.locator('#note').click();
      await page.keyboard.type('Silver otter');
      await delay(700);
      await page.locator('#login').click();
      await delay(1200);
    },
    /** @param {string} videoId @returns {Promise<Page>} The review page that opens. */
    async stop(videoId) {
      const frame = /** @type {import('@playwright/test').Frame} */ (pill());
      const box = await frame.locator('body').boundingBox();
      if (box) await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 4 });
      await realClick(page, frame.getByRole('button', { name: /^(Finish|Stop recording.*)$/ }).filter({ visible: true }));
      await waitForRec(probe, (r) => r === null, 'idle', 30_000);
      const review = await pollUntil(() => context.pages().find((p) => p.url().includes(`review.html?id=${videoId}`)), { message: 'review tab' });
      await review.waitForSelector('html[data-ready]');
      return review;
    },
    /** @param {string} videoId */
    async review(videoId) {
      const review = await context.newPage();
      await review.goto(`chrome-extension://${extensionId}/src/review/review.html?id=${videoId}`);
      await review.waitForSelector('html[data-ready]');
      return review;
    },
    async library() {
      const lib = await context.newPage();
      await lib.goto(`chrome-extension://${extensionId}/src/library/library.html`);
      await lib.waitForSelector('html[data-ready]');
      return lib;
    },
    /** @param {string} videoId Waits until everything is sent; returns the link. */
    async sent(videoId) {
      return pollUntil(async () => {
        const v = await videoRecord(probe, videoId);
        const { jobs } = await local(probe, videoId);
        const open = jobs.filter((j) => j.state !== 'done');
        return v?.['remote']?.link && v['remote'].sentSteps > 0 && open.length === 0 ? /** @type {string} */ (v['remote'].link) : null;
      }, { timeoutMs: 60_000, message: 'everything sent' });
    },
  };
}

/** @param {Page} page @param {string} videoId */
const jobsSettled = (page, videoId) =>
  pollUntil(async () => ((await local(page, videoId)).jobs.every((j) => j.state === 'done') ? true : null), { timeoutMs: 60_000, message: 'local jobs to end' });

for (const kind of /** @type {const} */ (['video', 'steps'])) test.describe(kind, () => {
  if (kind === 'steps') test.use({ extraBrowserArgs: FAKE_MIC });
  test(`keep on this computer (${kind}): the server receives no request at all, whatever is done with it; Send link later works`, async ({ context, extensionId, serviceWorker }) => {
    test.setTimeout(240_000);
    await withShuttle({ context, extensionId, serviceWorker }, async (t) => {
      const popup = await t.popup();
      if (kind === 'steps') await popup.getByRole('radio', { name: 'Steps only' }).click();
      const choice = popup.getByRole('radiogroup', { name: 'Where it goes' });
      await expect(choice.getByRole('radio', { name: 'Send to my server' })).toBeChecked();
      await choice.getByRole('radio', { name: 'Keep on this computer' }).click();
      await expect(popup.locator('#pop-dest-hint')).toContainText(kind === 'steps' ? 'No link, transcript or narration' : 'No link, transcript or narrated steps');
      if (kind === 'steps') await expect(popup.getByRole('switch', { name: 'Narrate' })).toBeDisabled();

      t.server.requests.length = 0;
      const videoId = await t.record(popup);
      await t.act();
      const review = await t.stop(videoId);
      await expect(review.locator('.rv-status')).toHaveText('Kept on this computer');
      await jobsSettled(t.probe, videoId);

      // Everything its owner can do with it.
      await review.bringToFront();
      await review.getByRole('textbox', { name: 'Video title' }).fill('Kept title');
      await review.keyboard.press('Enter');
      if (kind === 'video') await review.getByRole('tab', { name: /Steps/ }).click();
      await review.locator('#rv-goal').fill('Kept goal');
      await review.keyboard.press('Enter');
      await pollUntil(async () => {
        const v = await videoRecord(t.probe, videoId);
        return v?.['title'] === 'Kept title' && v['goal'] === 'Kept goal';
      }, { message: 'title and goal saved here' });
      if (kind === 'video') {
        await expect(review.getByText('Send the link to get a transcript.')).toBeAttached();
        await review.getByRole('slider', { name: 'Start of video' }).focus();
        await review.keyboard.press('Shift+ArrowRight');
        await expect(review.locator('.rv-save-status')).toHaveText('Changes are saved on this computer.');
        await pollUntil(async () => {
          const v = await videoRecord(t.probe, videoId);
          return v && v['editsVersion'] > 0 && v['finalEditsVersion'] === v['editsVersion'];
        }, { timeoutMs: 60_000, message: 'render' });
      }
      await review.reload();
      await review.waitForSelector('html[data-ready]');
      expect(asked(t.server), 'requests to the server').toEqual([]);
      // Another "hide" setting, saved on the Options page (which reads the server's own settings).
      const options = await context.newPage();
      await options.goto(`chrome-extension://${extensionId}/src/options/options.html`);
      await options.getByRole('switch', { name: /email/i }).click();
      await delay(1500);
      // The browser starts again: the document that runs the jobs opens anew, and the extension
      // looks for unsent work.
      await serviceWorker.evaluate(() => chrome.offscreen.closeDocument().catch(() => undefined));
      await ask(t.probe, 'sw', 'sw/ensure-offscreen');
      await delay(4000);
      await jobsSettled(t.probe, videoId);

      expect(asked(t.server).filter((r) => r !== 'GET /api/settings' && r !== 'GET /api/me'), 'requests to the server').toEqual([]);
      expect(await onServer(t.server, videoId)).toEqual([]);
      const kept = await videoRecord(t.probe, videoId);
      expect(kept?.['remote']).toBeNull();
      expect((await local(t.probe, videoId)).segments).toEqual([]);

      // The library lists what the server has; it says nothing about this recording.
      const lib = await t.library();
      await expect(lib.locator(`[data-id="${videoId}"] .lb-meta`)).toContainText('Kept on this computer');
      expect(t.server.requests.every((/** @type {any} */ r) => r.method === 'GET' && !JSON.stringify(r).includes(videoId))).toBe(true);

      // The next popup remembers the choice.
      const again = await t.popup();
      await expect(again.getByRole('radio', { name: 'Keep on this computer' })).toBeChecked();
      await again.close();

      // Later: Send link.
      await review.bringToFront();
      await review.getByRole('button', { name: 'Send link' }).click();
      const link = await t.sent(videoId);
      const html = await (await fetch(link)).text();
      expect(html).toContain('Kept title');
      expect(html).toContain('Silver otter');
      if (kind === 'video') {
        await pollUntil(async () => (await t.server.db.prepare('SELECT has_transcript AS t FROM videos WHERE id = ?').bind(videoId).first())?.['t'], { timeoutMs: 60_000, message: 'transcript' });
      }
    });
  });
});

test('keep on this computer: a crash while recording recovers it and still sends nothing', async ({ context, extensionId, serviceWorker }) => {
  test.setTimeout(120_000);
  await withShuttle({ context, extensionId, serviceWorker }, async (t) => {
    const popup = await t.popup();
    await popup.getByRole('radio', { name: 'Keep on this computer' }).click();
    t.server.requests.length = 0;
    const videoId = await t.record(popup);
    await t.act();
    await serviceWorker.evaluate(() => chrome.offscreen.closeDocument());
    await ask(t.probe, 'sw', 'sw/ensure-offscreen');
    await pollUntil(async () => ((await videoRecord(t.probe, videoId))?.['state'] === 'recovered' ? true : null), { message: 'recovered' });
    await delay(3000);
    await jobsSettled(t.probe, videoId);
    expect(asked(t.server)).toEqual([]);
  });
});

test('Remove from server, keep here: nothing is left there, the link is dead, all is left here, and it can be sent again', async ({ context, extensionId, serviceWorker }) => {
  test.setTimeout(240_000);
  await withShuttle({ context, extensionId, serviceWorker }, async (t) => {
    const videoId = await t.record(await t.popup());
    await t.act();
    const review = await t.stop(videoId);
    const link = await t.sent(videoId);
    expect((await fetch(link)).status).toBe(200);
    expect((await onServer(t.server, videoId)).length).toBeGreaterThan(3);
    const before = await local(t.probe, videoId);

    await review.bringToFront();
    await review.getByRole('button', { name: 'Link settings' }).click();
    await review.getByRole('button', { name: 'Remove from server, keep here' }).click();
    const dialog = review.getByRole('dialog', { name: /^Remove ".*" from your server\?$/ });
    await expect(dialog).toContainText('The link stops working');
    // Cancel changes nothing.
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    expect((await fetch(link)).status).toBe(200);
    await review.getByRole('button', { name: 'Link settings' }).click();
    await review.getByRole('button', { name: 'Remove from server, keep here' }).click();
    await dialog.getByRole('button', { name: 'Remove from server' }).click();
    await expect(review.locator('.rv-status')).toHaveText('Kept on this computer', { timeout: 20_000 });
    await expect(review.getByRole('button', { name: 'Send link' })).toBeVisible();
    await expect(review.getByRole('button', { name: 'Copy link' })).toBeHidden();

    expect(await onServer(t.server, videoId)).toEqual([]);
    expect((await fetch(link)).status).toBe(404);
    expect((await fetch(`${link}/ai.md`)).status).toBe(404);
    const after = await local(t.probe, videoId);
    expect(after.steps).toEqual(before.steps);
    expect(after.files).toEqual(before.files);
    expect(after.segments).toEqual(before.segments);

    // Changes stay here.
    t.server.requests.length = 0;
    await review.getByRole('textbox', { name: 'Video title' }).fill('Second life');
    await review.keyboard.press('Enter');
    await review.getByRole('slider', { name: 'Start of video' }).focus();
    await review.keyboard.press('Shift+ArrowRight');
    await pollUntil(async () => {
      const v = await videoRecord(t.probe, videoId);
      return v && v['editsVersion'] > 0 && v['finalEditsVersion'] === v['editsVersion'];
    }, { timeoutMs: 60_000, message: 'render' });
    await serviceWorker.evaluate(() => chrome.offscreen.closeDocument().catch(() => undefined));
    await ask(t.probe, 'sw', 'sw/ensure-offscreen');
    await delay(3000);
    expect(asked(t.server)).toEqual([]);

    await review.getByRole('button', { name: 'Send link' }).click();
    const second = await t.sent(videoId);
    expect(second).not.toBe(link);
    const html = await (await fetch(second)).text();
    expect(html).toContain('Second life');
    expect((await fetch(link)).status).toBe(404);
    await pollUntil(async () => (await t.server.db.prepare('SELECT has_transcript AS t FROM videos WHERE id = ?').bind(videoId).first())?.['t'], { timeoutMs: 60_000, message: 'transcript' });
  });
});

test('Remove from server while it cannot be reached: said, kept waiting over a restart, done later; also after Delete here', async ({ context, extensionId, serviceWorker }) => {
  test.setTimeout(240_000);
  await withShuttle({ context, extensionId, serviceWorker }, async (t) => {
    /** @type {{ id: string, link: string }[]} */
    const made = [];
    for (let i = 0; i < 2; i += 1) {
      const videoId = await t.record(await t.popup());
      await t.act();
      const review = await t.stop(videoId);
      made.push({ id: videoId, link: await t.sent(videoId) });
      await review.close();
      await t.page.goto(t.page.url().replace(/pages\/.*/, 'pages/login.html'));
    }
    const [first, second] = /** @type {[{ id: string, link: string }, { id: string, link: string }]} */ (/** @type {unknown} */ (made));
    const lib = await t.library();
    await t.server.setOffline(true);
    for (const v of made) {
      const card = lib.locator(`[data-id="${v.id}"]`);
      await card.getByRole('button', { name: /^More actions/ }).click();
      await lib.getByRole('menuitem', { name: 'Remove from server, keep here' }).click();
      await lib.getByRole('dialog').getByRole('button', { name: 'Remove from server' }).click();
      await expect(card.locator('.lb-meta')).toContainText('Removing from your server…');
      await expect(card.getByRole('button', { name: 'Copy link' })).toHaveCount(0);
    }
    const review = await t.review(first.id);
    await expect(review.getByText(/isn't deleted yet/)).toBeVisible({ timeout: 40_000 });
    // The second one is deleted here before its server copy is gone.
    await lib.bringToFront();
    const card = lib.locator(`[data-id="${second.id}"]`);
    await card.getByRole('button', { name: /^More actions/ }).click();
    await lib.getByRole('menuitem', { name: 'Delete' }).click();
    await expect(lib.getByRole('dialog')).toContainText('from your server');
    await lib.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
    await expect(card).toHaveCount(0);

    await serviceWorker.evaluate(() => chrome.offscreen.closeDocument().catch(() => undefined));
    await t.server.setOffline(false);
    expect((await fetch(first.link)).status).toBe(200);
    await review.bringToFront();
    await review.getByRole('button', { name: 'Try again' }).click();
    await expect(review.locator('.rv-status')).toHaveText('Kept on this computer', { timeout: 60_000 });
    await expect(review.getByText(/isn't deleted yet/)).toHaveCount(0);
    await pollUntil(async () => ((await onServer(t.server, second.id)).length === 0 ? true : null), { timeoutMs: 90_000, message: 'the deleted one to go too' });
    expect(await onServer(t.server, first.id)).toEqual([]);
    expect((await fetch(first.link)).status).toBe(404);
  });
});

test('Remove from server is refused when a file is missing here', async ({ context, extensionId, serviceWorker }) => {
  test.setTimeout(120_000);
  await withShuttle({ context, extensionId, serviceWorker }, async (t) => {
    const videoId = await t.record(await t.popup());
    await t.act();
    const review = await t.stop(videoId);
    const link = await t.sent(videoId);
    await review.close();
    await t.probe.evaluate(async (id) => {
      const opfs = await import(chrome.runtime.getURL('src/store/opfs.js'));
      const db = await import(chrome.runtime.getURL('src/store/db.js'));
      const step = (await db.getSteps(id)).find((/** @type {any} */ s) => s.shotFile);
      await opfs.deleteFile(id, `steps/${step.shotFile}`);
    }, videoId);
    const lib = await t.library();
    await lib.locator(`[data-id="${videoId}"]`).getByRole('button', { name: /^More actions/ }).click();
    await lib.getByRole('menuitem', { name: 'Remove from server, keep here' }).click();
    await expect(lib.getByText('Some files of this recording are missing on this computer, so it stays on your server.')).toBeVisible();
    await expect(lib.getByRole('dialog')).toHaveCount(0);
    expect((await fetch(link)).status).toBe(200);
  });
});

/**
 * @param {import('@playwright/test').Page} lib @param {string} videoId
 */
async function removeInLibrary(lib, videoId) {
  await lib.bringToFront();
  await lib.locator(`[data-id="${videoId}"]`).getByRole('button', { name: /^More actions/ }).click();
  await lib.getByRole('menuitem', { name: 'Remove from server, keep here' }).click();
  await lib.getByRole('dialog').getByRole('button', { name: 'Remove from server' }).click();
}

test('the gate: whatever job is queued for a recording kept here, the server receives nothing', async ({ context, extensionId, serviceWorker }) => {
  test.setTimeout(120_000);
  await withShuttle({ context, extensionId, serviceWorker }, async (t) => {
    const popup = await t.popup();
    await popup.getByRole('radio', { name: 'Keep on this computer' }).click();
    t.server.requests.length = 0;
    const videoId = await t.record(popup);
    await t.act();
    await t.stop(videoId);
    await jobsSettled(t.probe, videoId);
    await serviceWorker.evaluate(() => chrome.offscreen.closeDocument().catch(() => undefined));
    // As if a fault (or an older version) had left every kind of sending job for it.
    const types = ['finish-live', 'create-remote', 'send-final', 'transcribe', 'stitch', 'publish', 'patch'];
    await t.probe.evaluate(async ({ id, types }) => {
      const db = await import(chrome.runtime.getURL('src/store/db.js'));
      const opfs = await import(chrome.runtime.getURL('src/store/opfs.js'));
      await opfs.writeFile(id, 'audio/0.wav', new Blob([new Uint8Array(2000)]));
      await db.putSegment({ videoId: id, n: 0, startMs: 0, durationMs: 1000, state: 'pending', result: null });
      await db.queuePatch(id, { title: 'Never sent' });
      for (const type of types) {
        await db.putJob({ id: type === 'transcribe' ? `${id}:transcribe:0` : `${id}:${type}`, videoId: id, type, state: 'pending', attempts: 0, runAfter: 0, version: 0, error: null });
      }
    }, { id: videoId, types });
    await ask(t.probe, 'sw', 'sw/ensure-offscreen');
    await jobsSettled(t.probe, videoId);
    expect((await local(t.probe, videoId)).jobs.filter((j) => types.includes(j.type)).length).toBe(types.length);
    await delay(1000);
    expect(asked(t.server)).toEqual([]);
  });
});

for (const [what, request, job] of /** @type {const} */ ([
  ['the video file', 'PUT .*/parts/', 'finish-live'],
  ['the sound', 'POST .*/segments/|PUT .*/segments/', 'transcribe'],
  ['the steps', 'PUT .*/files/pattern', 'publish'],
])) {
  test(`Remove from server while ${what} is on its way: only the delete follows, and nothing is left`, async ({ context, extensionId, serviceWorker }) => {
    test.setTimeout(120_000);
    await withShuttle({ context, extensionId, serviceWorker }, async (t) => {
      const release = t.server.hold(new RegExp(`^(${request})`));
      const videoId = await t.record(await t.popup());
      await t.act();
      await t.stop(videoId);
      await pollUntil(async () => (await local(t.probe, videoId)).jobs.some((j) => j.type === job && j.state === 'running'), { timeoutMs: 30_000, message: () => `${job} to run` });
      const lib = await t.library();
      expect((await local(t.probe, videoId)).jobs.find((j) => j.type === job)?.state).toBe('running');
      await removeInLibrary(lib, videoId);
      const card = lib.locator(`[data-id="${videoId}"]`);
      await expect(card.locator('.lb-meta')).toContainText('Removing from your server…');
      const before = t.server.requests.length;
      release();
      await expect(card.locator('.lb-meta')).toHaveText(/Kept on this computer$/, { timeout: 30_000 });
      await jobsSettled(t.probe, videoId);
      await delay(2000);
      const after = asked({ requests: t.server.requests.slice(before) }).filter((r) => r.includes(videoId));
      expect(after.filter((r) => !r.startsWith('DELETE ')), 'requests after the removal').toEqual([]);
      expect(await onServer(t.server, videoId)).toEqual([]);
      const kept = await videoRecord(t.probe, videoId);
      expect(kept?.['remote']).toBeNull();
      expect((await local(t.probe, videoId)).files).toContain('original');
    });
  });
}

test('Remove from server, then Send link at once (steps only): the old link is dead, the new one works', async ({ context, extensionId, serviceWorker }) => {
  test.setTimeout(120_000);
  await withShuttle({ context, extensionId, serviceWorker }, async (t) => {
    await t.probe.evaluate(async () => (await import(chrome.runtime.getURL('src/shared/settings.js'))).saveSettings({ micOn: false }));
    const popup = await t.popup();
    await popup.getByRole('radio', { name: 'Steps only' }).click();
    const videoId = await t.record(popup);
    await t.act();
    const review = await t.stop(videoId);
    const link = await t.sent(videoId);
    const release = t.server.hold(/^DELETE /);
    await review.bringToFront();
    await review.getByRole('button', { name: 'Link settings' }).click();
    await review.getByRole('button', { name: 'Remove from server, keep here' }).click();
    await review.getByRole('dialog').getByRole('button', { name: 'Remove from server' }).click();
    await review.getByRole('button', { name: 'Send link' }).click();
    release();
    const again = await t.sent(videoId);
    expect(again).not.toBe(link);
    expect((await fetch(link)).status).toBe(404);
    expect(await (await fetch(again)).text()).toContain('Silver otter');
  });
});

test('Remove from server: another server is never asked, a refused key waits, and both go on once connected right', async ({ context, extensionId, serviceWorker }) => {
  test.setTimeout(180_000);
  const other = await startServer();
  try {
    await withShuttle({ context, extensionId, serviceWorker }, async (t) => {
      const videoId = await t.record(await t.popup());
      await t.act();
      const review = await t.stop(videoId);
      const link = await t.sent(videoId);
      await review.close();
      const connect = async (/** @type {any} */ server) => {
        const setup = await context.newPage();
        await setup.goto(`chrome-extension://${extensionId}/src/setup/setup.html`);
        const off = setup.getByRole('button', { name: 'Disconnect' });
        await delay(500);
        if (await off.isVisible()) {
          await off.click();
          await setup.getByRole('dialog').getByRole('button', { name: 'Disconnect' }).click();
          await expect(setup.locator('[data-live="polite"]')).toHaveText('Disconnected');
        }
        if (server) {
          await setup.getByLabel('Server address').fill(server.origin);
          await setup.locator('#setup-key').fill(server.ownerKey);
          await setup.getByRole('button', { name: 'Connect', exact: true }).click();
          await expect(setup.locator('[data-live="polite"]')).toHaveText('Connected', { timeout: 15_000 });
        }
        await setup.close();
      };

      // Another server is connected: refused before anything changes.
      await connect(other);
      const lib = await t.library();
      await lib.locator(`[data-id="${videoId}"]`).getByRole('button', { name: /^More actions/ }).click();
      await lib.getByRole('menuitem', { name: 'Remove from server, keep here' }).click();
      await expect(lib.getByText(/^This copy is on 127\.0\.0\.1:\d+\. Connect that server first\.$/)).toBeVisible();
      expect((await videoRecord(t.probe, videoId))?.['remote']?.link).toBe(link);
      expect((await fetch(link)).status).toBe(200);
      // Nor does it get anything else of a video whose link is elsewhere: a new title, a trim, settings.
      const elsewhere = await t.review(videoId);
      await elsewhere.bringToFront();
      await elsewhere.getByRole('textbox', { name: 'Video title' }).fill('Not for B');
      await elsewhere.keyboard.press('Enter');
      await elsewhere.getByRole('slider', { name: 'Start of video' }).focus();
      await elsewhere.keyboard.press('Shift+ArrowRight');
      await expect(elsewhere.getByText(/^This link is on another server/)).toBeVisible({ timeout: 30_000 });
      await elsewhere.getByRole('button', { name: 'Link settings' }).click();
      await expect(elsewhere.getByText(/^This link is on 127/)).toBeVisible();
      await delay(1500);
      await elsewhere.close();
      expect(asked(other).filter((r) => r.includes(videoId))).toEqual([]);

      // The right server with a key it refuses: the removal waits and says why.
      await configureServer(t.probe, /** @type {any} */ ({ origin: t.server.origin, ownerKey: `shk_${'x'.repeat(43)}` }));
      await lib.reload();
      await lib.waitForSelector('html[data-ready]');
      await removeInLibrary(lib, videoId);
      const page = await t.review(videoId);
      await expect(page.getByText(/didn't accept the owner key/)).toBeVisible({ timeout: 20_000 });

      // Disconnected, then the other server: still said, and the other one gets no DELETE.
      await connect(null);
      await page.reload();
      await expect(page.getByText(/isn't deleted yet/)).toBeVisible();
      await connect(other);
      await page.reload();
      await page.getByRole('button', { name: 'Try again' }).click();
      await delay(2000);
      await expect(page.getByText(/isn't connected to that server/)).toBeVisible();
      expect(asked(other).filter((r) => r.startsWith('DELETE'))).toEqual([]);
      expect((await fetch(link)).status).toBe(200);

      // Connected right: it goes by itself.
      await connect(t.server);
      await pollUntil(async () => ((await onServer(t.server, videoId)).length === 0 ? true : null), { timeoutMs: 30_000, message: 'the copy to go' });
      expect((await fetch(link)).status).toBe(404);
      await expect(page.locator('.rv-status')).toHaveText('Kept on this computer', { timeout: 15_000 });
    });
  } finally {
    await other.stop();
  }
});

test('two servers: a send that broke off never goes on to the other one; a removal that waits does not hold a new send there', async ({ context, extensionId, serviceWorker }) => {
  test.setTimeout(180_000);
  const other = await startServer();
  try {
    await withShuttle({ context, extensionId, serviceWorker }, async (t) => {
      const popup = await t.popup();
      await popup.getByRole('radio', { name: 'Keep on this computer' }).click();
      const videoId = await t.record(popup);
      await t.act();
      const review = await t.stop(videoId);
      await jobsSettled(t.probe, videoId);
      const connect = async (/** @type {any} */ server) => {
        const setup = await context.newPage();
        await setup.goto(`chrome-extension://${extensionId}/src/setup/setup.html`);
        await setup.getByRole('button', { name: 'Disconnect' }).click();
        await setup.getByRole('dialog').getByRole('button', { name: 'Disconnect' }).click();
        await expect(setup.locator('[data-live="polite"]')).toHaveText('Disconnected');
        await setup.getByLabel('Server address').fill(server.origin);
        await setup.locator('#setup-key').fill(server.ownerKey);
        await setup.getByRole('button', { name: 'Connect', exact: true }).click();
        await expect(setup.locator('[data-live="polite"]')).toHaveText('Connected', { timeout: 15_000 });
        await setup.close();
        await review.reload();
        await review.waitForSelector('html[data-ready]');
        await review.bringToFront();
      };

      // The file is on its way to the first server when that one goes away.
      const release = t.server.hold(/^PUT .*\/parts\//);
      await review.bringToFront();
      await review.getByRole('button', { name: 'Send link' }).click();
      await pollUntil(async () => ((await videoRecord(t.probe, videoId))?.['remote']?.link ? true : null), { timeoutMs: 20_000, message: 'the link on the first server' });
      await t.server.setOffline(true);
      release();
      await connect(other);
      await delay(3000);
      expect(asked(other).filter((r) => r.includes(videoId) || r.startsWith('POST /api/videos'))).toEqual([]);
      expect((await videoRecord(t.probe, videoId))?.['remote']?.origin).toBe(t.server.origin);

      // Its owner gives that send up; the half-sent copy waits for its own server.
      await review.getByRole('button', { name: 'Cancel sending' }).click();
      await expect(review.getByText(/isn't connected to that server/)).toBeVisible({ timeout: 30_000 });
      await review.getByRole('button', { name: 'Send link' }).click();
      const link = await pollUntil(async () => {
        const v = await videoRecord(t.probe, videoId);
        return v?.['remote']?.sentSteps > 0 ? v?.['remote'].link : null;
      }, { timeoutMs: 60_000, message: 'sent to the other server' });
      expect(link.startsWith(other.origin)).toBe(true);
      await expect(review.locator('.rv-status')).toContainText('Sent', { timeout: 15_000 });
      expect((await fetch(link)).status).toBe(200);

      // Back on the first server, its copy goes; the link on the other one stays.
      await t.server.setOffline(false);
      await connect(t.server);
      await pollUntil(async () => ((await onServer(t.server, videoId)).length === 0 ? true : null), { timeoutMs: 30_000, message: 'the first copy to go' });
      expect((await fetch(link)).status).toBe(200);
    });
  } finally {
    await other.stop();
  }
});

test('Remove from server for a video whose file the server already removed; sent again, it plays', async ({ context, extensionId, serviceWorker }) => {
  test.setTimeout(120_000);
  await withShuttle({ context, extensionId, serviceWorker }, async (t) => {
    const videoId = await t.record(await t.popup());
    await t.act();
    await t.stop(videoId);
    const link = await t.sent(videoId);
    // What the rule does (server/src/cron.js).
    const { media_key: key } = await t.server.db.prepare('SELECT media_key FROM videos WHERE id = ?').bind(videoId).first();
    await t.server.r2.delete(key);
    await t.server.db.prepare('UPDATE videos SET media_key = NULL, media_bytes = 0, media_removed_at = ? WHERE id = ?').bind(Date.now(), videoId).run();
    const lib = await t.library();
    const card = lib.locator(`[data-id="${videoId}"]`);
    await expect(card.getByText('Video removed')).toBeVisible();
    await card.getByRole('button', { name: /^More actions/ }).click();
    await lib.getByRole('menuitem', { name: 'Remove from server, keep here' }).click();
    await lib.getByRole('dialog').getByRole('button', { name: 'Remove from server' }).click();
    await expect(card.locator('.lb-meta')).toHaveText(/Kept on this computer$/, { timeout: 30_000 });
    await expect(card.getByText('Video removed')).toHaveCount(0);
    expect(await onServer(t.server, videoId)).toEqual([]);
    await card.getByRole('button', { name: /^More actions/ }).click();
    await lib.getByRole('menuitem', { name: 'Send link' }).click();
    const again = await t.sent(videoId);
    expect(again).not.toBe(link);
    const media = await fetch(`${again}/media`, { headers: { range: 'bytes=0-99' } });
    expect(media.status).toBe(206);
  });
});

/**
 * Records and sends a video with steps, then loses this computer's side of it as a reinstall does (nothing
 * a person can click does that).
 * @param {Awaited<ReturnType<typeof tools>>} t
 * @returns {Promise<{ videoId: string, link: string, title: string }>}
 */
async function onlyOnServer(t) {
  const videoId = await t.record(await t.popup());
  await t.act();
  const review = await t.stop(videoId);
  const link = await t.sent(videoId);
  await review.close();
  const title = /** @type {string} */ ((await videoRecord(t.probe, videoId))?.['title']);
  await t.probe.evaluate(async (id) => {
    const db = await import(chrome.runtime.getURL('src/store/db.js'));
    const opfs = await import(chrome.runtime.getURL('src/store/opfs.js'));
    await opfs.deleteVideoFiles(id);
    await db.deleteVideoRecords(id);
  }, videoId);
  return { videoId, link, title };
}

/** Opens a card's menu and chooses. @param {Page} lib @param {string} videoId @param {string} item */
async function choose(lib, videoId, item) {
  await lib.bringToFront();
  await lib.locator(`[data-id="${videoId}"]`).getByRole('button', { name: /^More actions/ }).click();
  await lib.getByRole('menuitem', { name: item, exact: true }).click();
}

/** Setup page: disconnects, then connects this server. @param {BrowserContext} context @param {string} extensionId @param {any} server */
async function connectTo(context, extensionId, server) {
  const setup = await context.newPage();
  await setup.goto(`chrome-extension://${extensionId}/src/setup/setup.html`);
  await setup.getByRole('button', { name: 'Disconnect' }).click();
  await setup.getByRole('dialog').getByRole('button', { name: 'Disconnect' }).click();
  await expect(setup.locator('[data-live="polite"]')).toHaveText('Disconnected');
  await setup.getByLabel('Server address').fill(server.origin);
  await setup.locator('#setup-key').fill(server.ownerKey);
  await setup.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(setup.locator('[data-live="polite"]')).toHaveText('Connected', { timeout: 15_000 });
  await setup.close();
}

test.describe('only on the server', () => {
  test('Delete really deletes it there: said only when done, and it survives a reload, a closed page and a closed offscreen document', async ({ context, extensionId, serviceWorker }) => {
    test.setTimeout(240_000);
    await withShuttle({ context, extensionId, serviceWorker }, async (t) => {
      const one = await onlyOnServer(t);
      await t.page.goto(t.page.url().replace(/pages\/.*/, 'pages/login.html'));
      const two = await onlyOnServer(t);
      const lib = await t.library();
      const card = (/** @type {Page} */ page, /** @type {string} */ id) => page.locator(`[data-id="${id}"]`);
      await expect(card(lib, one.videoId).locator('.lb-meta')).toContainText('On your server only');

      // The server can be reached: gone there, then said.
      await choose(lib, one.videoId, 'Delete');
      const dialog = lib.getByRole('dialog');
      await expect(dialog).toContainText('This deletes the recording from your server. The link stops working.');
      await expect(dialog).not.toContainText('this computer');
      await dialog.getByRole('button', { name: 'Delete' }).click();
      await expect(lib.getByText(`Deleted "${one.title}"`)).toBeVisible({ timeout: 15_000 });
      expect(await onServer(t.server, one.videoId)).toEqual([]);
      expect((await fetch(one.link)).status).toBe(404);
      await expect(card(lib, one.videoId)).toHaveCount(0);
      expect((await fetch(two.link)).status, 'the other one stays').toBe(200);

      // It cannot: the list still comes, the deletion does not get through.
      t.server.setBroken(new RegExp(`^/api/videos/${two.videoId}$`));
      await choose(lib, two.videoId, 'Delete');
      await lib.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
      await expect(card(lib, two.videoId).locator('.lb-meta')).toContainText('Deleting from your server…');
      await expect(card(lib, two.videoId).getByRole('img', { name: /isn't deleted yet.*the link still works/ })).toBeVisible({ timeout: 60_000 });
      await expect(card(lib, two.videoId).getByRole('button', { name: 'Copy link' })).toHaveCount(0);
      await expect(lib.getByText(`Deleted "${two.title}"`)).toHaveCount(0);
      await lib.reload();
      await lib.waitForSelector('html[data-ready]');
      await expect(card(lib, two.videoId).locator('.lb-meta')).toContainText('Deleting from your server…');
      await expect(card(lib, two.videoId).getByRole('link')).toHaveCount(0);

      // The page and the document that works are closed; the server is back; the library is opened again.
      await lib.close();
      await serviceWorker.evaluate(() => chrome.offscreen.closeDocument().catch(() => undefined));
      expect((await fetch(two.link)).status).toBe(200);
      t.server.setBroken(null);
      const again = await t.library();
      await pollUntil(async () => ((await onServer(t.server, two.videoId)).length === 0 ? true : null), { timeoutMs: 90_000, message: 'the second one to go' });
      expect((await fetch(two.link)).status).toBe(404);
      await expect(card(again, two.videoId)).toHaveCount(0);
    });
  });

  test('with another server connected it is never asked, by Delete, Rename or Link settings; each says only what is true', async ({ context, extensionId, serviceWorker }) => {
    test.setTimeout(240_000);
    const other = await startServer();
    try {
      await withShuttle({ context, extensionId, serviceWorker }, async (t) => {
        const { videoId, link } = await onlyOnServer(t);
        await context.addInitScript(() => {
          /** @type {any} */ (window).clips = [];
          Object.defineProperty(navigator.clipboard, 'writeText', { value: async (/** @type {string} */ text) => void (/** @type {any} */ (window).clips.push(text)) });
        });
        const lib = await t.library();
        const card = lib.locator(`[data-id="${videoId}"]`);
        const name = card.locator('.lb-title');
        const row = async () => (await t.server.db.prepare('SELECT title AS t FROM videos WHERE id = ?').bind(videoId).first())?.['t'];
        const rename = async (/** @type {string} */ to) => {
          await choose(lib, videoId, 'Rename');
          await lib.getByRole('textbox', { name: 'Video title' }).fill(to);
          await lib.keyboard.press('Enter');
        };

        // Nothing here to send, save or copy.
        await card.getByRole('button', { name: /^More actions/ }).click();
        await expect(lib.getByRole('menuitem', { name: 'Send link' })).toHaveCount(0);
        await expect(lib.getByRole('menuitem', { name: 'Remove from server, keep here' })).toHaveCount(0);
        await lib.keyboard.press('Escape');

        // A new name is shown only when the server has it.
        await rename('New name');
        await expect(name).toHaveText('New name');
        expect(await row()).toBe('New name');
        await t.server.setOffline(true);
        await rename('Lost name');
        await expect(lib.getByText("Couldn't rename it on your server. Try again.")).toBeVisible();
        await expect(name).toHaveText('New name');
        await t.server.setOffline(false);

        // A new link: the card copies that one, not the dead one.
        await choose(lib, videoId, 'Link settings');
        await lib.getByRole('button', { name: 'Make a new link' }).click();
        await lib.getByRole('dialog', { name: 'Make a new link?' }).getByRole('button', { name: 'Make a new link' }).click();
        await expect(lib.getByText('New link copied')).toBeVisible();
        await lib.keyboard.press('Escape');
        await expect(lib.getByRole('dialog')).toHaveCount(0);
        await expect(card.getByRole('button', { name: /^More actions/ })).toBeFocused();
        await lib.evaluate(() => void (/** @type {any} */ (window).clips.length = 0));
        await card.getByRole('button', { name: 'Copy link' }).click();
        const fresh = await pollUntil(() => lib.evaluate(() => /** @type {any} */ (window).clips.at(-1)), { message: 'a copied link' });
        expect(fresh).not.toBe(link);
        expect((await fetch(fresh)).status).toBe(200);

        // This page still lists the first server; the second one is connected meanwhile.
        await connectTo(context, extensionId, other);
        await rename('Not for B');
        await expect(name).toHaveText('New name');
        await choose(lib, videoId, 'Link settings');
        await expect(lib.getByText(/^This link is on 127/)).toBeVisible();
        await lib.keyboard.press('Escape');
        await choose(lib, videoId, 'Delete');
        await expect(lib.getByText(/^This recording is on 127\.0\.0\.1:\d+\. Connect that server first\.$/)).toBeVisible();
        await delay(1000);
        expect(asked(other).filter((r) => r.includes(videoId))).toEqual([]);
        expect((await fetch(fresh)).status).toBe(200);

        // Asked on the first server, which cannot be reached, and then the other one is connected.
        await connectTo(context, extensionId, t.server);
        t.server.setBroken(new RegExp(`^/api/videos/${videoId}$`));
        await choose(lib, videoId, 'Delete');
        await lib.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
        await expect(card.locator('.lb-meta')).toContainText('Deleting from your server…');
        // Its tries are over (the request itself is repeated a few times).
        await expect(card.getByRole('img', { name: /isn't deleted yet/ })).toBeVisible({ timeout: 60_000 });
        await connectTo(context, extensionId, other);
        t.server.setBroken(null);
        await lib.reload();
        await lib.waitForSelector('html[data-ready]');
        await delay(4000);
        expect(asked(other).filter((r) => r.includes(videoId))).toEqual([]);
        expect((await fetch(fresh)).status).toBe(200);
        await connectTo(context, extensionId, t.server);
        await pollUntil(async () => ((await onServer(t.server, videoId)).length === 0 ? true : null), { timeoutMs: 60_000, message: 'it to go on its own server' });
      });
    } finally {
      await other.stop();
    }
  });
});

/** Everything the server stores, as text. @param {any} server */
async function allText(server) {
  let out = '';
  const tables = await server.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all();
  for (const { name } of tables.results) out += JSON.stringify((await server.db.prepare(`SELECT * FROM "${name}"`).all()).results);
  for (const o of (await server.r2.list({ prefix: '' })).objects) if (/\.(json|md|vtt|txt)$/.test(o.key)) out += `\n${o.key}\n${await (await server.r2.get(o.key)).text()}`;
  return out;
}

test.describe('automatic titles', () => {
  test('a tab title with an email or a hidden word never reaches the server; what the owner types does', async ({ context, extensionId, serviceWorker }) => {
    test.setTimeout(240_000);
    await withShuttle({ context, extensionId, serviceWorker }, async (t) => {
      const hide = async (/** @type {string} */ word) => {
        const options = await context.newPage();
        await options.goto(`chrome-extension://${extensionId}/src/options/options.html`);
        await options.getByLabel('Also hide fields that match').fill(word);
        await options.keyboard.press('Tab');
        await delay(1000);
        await options.close();
      };
      // An email in the title, sent from the start.
      await t.page.evaluate(() => (document.title = 'Inbox (3) - jane@example.com'));
      const first = await t.record(await t.popup());
      expect(await allText(t.server), 'the first request').not.toContain('jane@');
      await t.act();
      const review = await t.stop(first);
      const link = await t.sent(first);
      await expect(review.getByRole('textbox', { name: 'Video title' })).toHaveValue('Inbox (3) - [hidden]');
      const stored = await allText(t.server);
      expect(stored).toContain('Inbox (3) - [hidden]');
      expect(stored).not.toContain('jane@');
      for (const file of ['', '/pattern.json', '/pattern.md', '/ai.md']) {
        const reply = await fetch(link + file);
        expect(reply.status, file).toBe(200);
        expect(await reply.text(), file).not.toContain('jane@');
      }

      // Kept here, a word hidden only afterwards, then sent.
      await t.page.goto(t.page.url().replace(/pages\/.*/, 'pages/login.html'));
      const popup = await t.popup();
      await t.page.evaluate(() => (document.title = 'Falcon launch plan'));
      await popup.getByRole('radio', { name: 'Keep on this computer' }).click();
      const second = await t.record(popup);
      const kept = await t.stop(second);
      expect((await videoRecord(t.probe, second))?.['title']).toBe('Falcon launch plan');
      await hide('falcon');
      const lib = await t.library();
      await choose(lib, second, 'Send link');
      await pollUntil(async () => ((await videoRecord(t.probe, second))?.['remote']?.link ? true : null), { timeoutMs: 30_000, message: 'the link' });
      expect(await allText(t.server)).not.toMatch(/falcon/i);
      // Its review page was open all the time: passing through the title field saves nothing old.
      await kept.bringToFront();
      await kept.getByRole('textbox', { name: 'Video title' }).click();
      await kept.keyboard.press('Tab');
      await delay(2000);
      expect(await allText(t.server)).not.toMatch(/falcon/i);
      expect((await videoRecord(t.probe, second))?.['titleEdited']).toBe(false);

      // Sent, and its word hidden only later: the title and goal lose it too (page titles in steps are
      // hidden when they are recorded, not again).
      await t.page.goto(t.page.url().replace(/pages\/.*/, 'pages/login.html'));
      const third = await t.popup();
      await third.getByRole('radio', { name: 'Send to my server' }).click();
      await t.page.evaluate(() => (document.title = 'Osprey budget'));
      const late = await t.record(third);
      await t.act();
      await t.stop(late);
      const lateLink = await t.sent(late);
      expect(await allText(t.server)).toContain('Osprey budget');
      await hide('falcon, osprey');
      await pollUntil(async () => {
        const row = await t.server.db.prepare('SELECT title AS t FROM videos WHERE id = ?').bind(late).first();
        const pattern = await (await fetch(`${lateLink}/pattern.json`)).json();
        const heading = (await (await fetch(`${lateLink}/pattern.md`)).text()).split('\n')[0];
        const texts = [row?.['t'], pattern.title, pattern.goal, heading];
        return texts.every((x) => x && !/osprey/i.test(x)) ? true : null;
      }, { timeoutMs: 30_000, message: 'the word to leave the title' });

      // Typed by the owner: theirs to decide.
      await review.bringToFront();
      await review.getByRole('textbox', { name: 'Video title' }).fill('For jane@example.com');
      await review.keyboard.press('Enter');
      await pollUntil(async () => ((await allText(t.server)).includes('For jane@example.com') ? true : null), { timeoutMs: 30_000, message: 'the typed title' });
    });
  });
});
