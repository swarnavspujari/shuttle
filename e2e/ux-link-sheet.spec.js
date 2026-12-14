// @ts-check
/**
 * UX item 5: the Link settings sheet is a 400 px panel on the right of a wide window and a
 * bottom sheet on a phone-width one (screens.md 6.6). The title shows, nothing is clipped.
 */

import { expect, test } from './fixtures.js';
import { REVIEW_BROWSER_ARGS, installFakeBackground, openReviewScene } from './review-support.js';

test.use({ extraBrowserArgs: REVIEW_BROWSER_ARGS });

/**
 * Opens the sheet with the password switched on, so the most controls show.
 * @param {import('@playwright/test').Page} page
 */
async function openWithEverything(page) {
  await page.getByRole('button', { name: 'Link settings' }).click();
  const sheet = page.getByRole('dialog', { name: 'Link settings' });
  await expect(sheet).toBeVisible();
  await sheet.getByRole('switch', { name: 'Require a password' }).check();
  await expect(sheet.getByRole('textbox', { name: 'Password' })).toBeVisible({ timeout: 15_000 });
  return sheet;
}

/**
 * The title must be seen by a sighted person, not only named for a screen reader: it has real size
 * and lies inside the sheet.
 * @param {import('@playwright/test').Locator} sheet
 */
async function expectTitleSeen(sheet) {
  const title = sheet.getByRole('heading', { name: 'Link settings' });
  await expect(title).toBeVisible();
  const box = await sheet.boundingBox();
  const t = await title.boundingBox();
  if (!box || !t) throw new Error('no box');
  expect(t.width).toBeGreaterThan(60);
  expect(t.height).toBeGreaterThanOrEqual(16);
  expect(t.x).toBeGreaterThanOrEqual(box.x);
  expect(t.y).toBeGreaterThanOrEqual(box.y);
  expect(t.y + t.height).toBeLessThanOrEqual(box.y + box.height);
}

/**
 * Every control of the sheet must lie inside the window and inside the sheet.
 * @param {import('@playwright/test').Locator} sheet
 * @param {{ width: number, height: number }} viewport
 */
async function expectNothingClipped(sheet, viewport) {
  const box = await sheet.boundingBox();
  if (!box) throw new Error('sheet has no box');
  const controls = sheet.locator('button, input, [role="radio"]');
  const count = await controls.count();
  expect(count).toBeGreaterThan(8);
  for (let i = 0; i < count; i++) {
    const c = controls.nth(i);
    if (!(await c.isVisible())) continue;
    const label = (await c.getAttribute('aria-label')) ?? (await c.textContent()) ?? `#${i}`;
    // The sheet may scroll its body on a short window: bring the control into view first.
    await c.scrollIntoViewIfNeeded();
    const r = await c.boundingBox();
    if (!r) continue;
    expect(r.x, `${label} left edge`).toBeGreaterThanOrEqual(box.x - 0.5);
    expect(r.x + r.width, `${label} right edge`).toBeLessThanOrEqual(box.x + box.width + 0.5);
    expect(r.x + r.width, `${label} inside the window`).toBeLessThanOrEqual(viewport.width + 0.5);
    expect(r.y, `${label} top`).toBeGreaterThanOrEqual(-0.5);
    expect(r.y + r.height, `${label} bottom`).toBeLessThanOrEqual(viewport.height + 0.5);
  }
}

test('at 1280 px the link settings are a 400 px panel on the right with a visible title (UX 5)', async ({ context, extensionId, serviceWorker }) => {
  test.setTimeout(90_000);
  await installFakeBackground(serviceWorker);
  const { page } = await openReviewScene(context, extensionId, { server: true });
  await page.setViewportSize({ width: 1280, height: 800 });
  const sheet = await openWithEverything(page);

  const box = await sheet.boundingBox();
  if (!box) throw new Error('sheet has no box');
  expect(box.width).toBeGreaterThanOrEqual(396);
  expect(box.width).toBeLessThanOrEqual(404);
  expect(box.x + box.width).toBeGreaterThanOrEqual(1279);
  expect(box.x).toBeGreaterThan(800);
  expect(box.height).toBeGreaterThanOrEqual(700);

  await expectTitleSeen(sheet);

  await expect(sheet.getByRole('button', { name: 'Close' })).toBeVisible();
  await expect(sheet.getByRole('button', { name: 'Copy', exact: true }).first()).toBeVisible();
  await expectNothingClipped(sheet, { width: 1280, height: 800 });
  // The whole password is readable in its field (nothing cut off at the right).
  const pwField = sheet.getByRole('textbox', { name: 'Password' });
  expect(await pwField.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  // The password row's own Copy button is not clipped either.
  const pwCopy = sheet.getByRole('button', { name: 'Copy', exact: true }).nth(1);
  const pc = await pwCopy.boundingBox();
  if (!pc) throw new Error('password Copy has no box');
  expect(pc.x + pc.width).toBeLessThanOrEqual(box.x + box.width);

  // The page behind stays where it is, and Escape and the Close button both close the panel.
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
  await page.getByRole('button', { name: 'Link settings' }).click();
  await page.getByRole('dialog', { name: 'Link settings' }).getByRole('button', { name: 'Close' }).click();
  await expect(sheet).toBeHidden();
  await expect(page.getByRole('button', { name: 'Link settings' })).toBeFocused();
});

test('at phone width the link settings are a bottom sheet that fits (UX 5)', async ({ context, extensionId, serviceWorker }) => {
  test.setTimeout(90_000);
  await installFakeBackground(serviceWorker);
  const { page } = await openReviewScene(context, extensionId, { server: true });
  await page.setViewportSize({ width: 390, height: 780 });
  const sheet = await openWithEverything(page);

  const box = await sheet.boundingBox();
  if (!box) throw new Error('sheet has no box');
  expect(box.x).toBeLessThanOrEqual(1);
  expect(box.width).toBeGreaterThanOrEqual(388);
  expect(box.y + box.height).toBeGreaterThanOrEqual(779);
  expect(box.y).toBeGreaterThan(0);
  await expectTitleSeen(sheet);
  await expectNothingClipped(sheet, { width: 390, height: 780 });
});
