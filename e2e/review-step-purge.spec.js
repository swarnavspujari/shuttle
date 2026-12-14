// @ts-check
/**
 * T-15: a step deleted in the review page keeps its row (value, address, selectors) and picture
 * only for the undo time. When the page was closed inside the undo time, the next review page
 * removes them; a step another tab deleted a moment ago keeps its undo time.
 */

import { expect, test } from './fixtures.js';
import { REVIEW_BROWSER_ARGS, installFakeBackground, openReviewScene } from './review-support.js';

test.use({ extraBrowserArgs: REVIEW_BROWSER_ARGS, viewport: { width: 1440, height: 900 } });

test('steps deleted before the page closed are removed for good when it opens again (T-15)', async ({ context, extensionId, serviceWorker }) => {
  await installFakeBackground(serviceWorker);
  const { page, video } = await openReviewScene(context, extensionId, { steps: true });
  /** @param {{ id: string, deletedAt: number }[]} marks */
  const markDeleted = (marks) =>
    page.evaluate(async (list) => {
      const db = await import(chrome.runtime.getURL('src/store/db.js'));
      const steps = await db.getSteps(list[0]?.vid ?? '');
      for (const m of list) {
        const s = steps.find((/** @type {any} */ x) => x.id === m.id);
        if (s) await db.updateStep(s.id, (/** @type {any} */ r) => ({ ...r, deleted: true, deletedAt: m.deletedAt }));
      }
    }, marks.map((m) => ({ ...m, vid: video.id })));
  const local = () =>
    page.evaluate(async (vid) => {
      const { openDb } = await import(chrome.runtime.getURL('src/store/db.js'));
      const opfs = await import(chrome.runtime.getURL('src/store/opfs.js'));
      const db = await openDb();
      /** @type {any[]} */
      const all = await new Promise((r) => {
        const q = db.transaction('steps').objectStore('steps').getAll();
        q.onsuccess = () => r(q.result);
      });
      const mine = all.filter((s) => s.videoId === vid).sort((a, b) => a.order - b.order);
      return Promise.all(mine.map(async (s) => ({ id: s.id, deleted: Boolean(s.deleted), shot: (await opfs.getFile(vid, `steps/${s.shotFile}`)) !== null })));
    }, video.id);

  const before = await local();
  expect(before).toHaveLength(5);
  expect(before.every((s) => s.shot)).toBe(true);
  const [, second, third] = before;
  await markDeleted([
    { id: /** @type {any} */ (second).id, deletedAt: Date.now() - 60_000 },
    { id: /** @type {any} */ (third).id, deletedAt: Date.now() },
  ]);

  await page.reload();
  await page.waitForSelector('html[data-ready]');
  await expect(page.locator('.rv-step')).toHaveCount(3);
  await expect.poll(local).toEqual([
    { id: before[0]?.id, deleted: false, shot: true },
    { id: third?.id, deleted: true, shot: true },
    { id: before[3]?.id, deleted: false, shot: true },
    { id: before[4]?.id, deleted: false, shot: true },
  ]);
});
