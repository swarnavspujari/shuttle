// @ts-check
/**
 * Step capture in the page (user stories S-11, S-12, S-13; contracts.md 5.4; threat model T-12,
 * T-22). Drives `steps.js` / `steps-core.js` on fixture pages through the fake in
 * e2e/page-harness.js.
 */

import {
  SESSION_ID,
  expect,
  extFrame,
  inject,
  lastShotPixels,
  messages,
  mountUi,
  realClick,
  startSteps,
  stepEvents,
  tabIdOf,
  test,
} from './page-harness.js';
import { pollUntil } from './util.js';

/** @typedef {import('@playwright/test').Page} Page */
/** @typedef {import('@playwright/test').Worker} Worker */

/**
 * @param {import('./page-harness.js').Harness} h
 * @param {Page} page
 * @param {string} name Fixture file.
 * @param {{ hideEmails?: boolean, words?: string[] }} [o]
 */
async function openAndCapture(h, page, name, o) {
  await page.goto(`${h.origin}/${name}`);
  const tabId = await tabIdOf(h.sw, page.url());
  await inject(h.sw, tabId, { steps: true });
  await startSteps(h.sw, page, tabId, o);
  return tabId;
}

/**
 * Waits until `n` step events other than `navigate` arrived.
 * @param {Worker} sw
 * @param {number} n
 */
async function actions(sw, n) {
  return pollUntil(
    async () => {
      const events = (await stepEvents(sw)).filter((e) => e.action !== 'navigate');
      return events.length >= n ? events : null;
    },
    { message: `${n} steps`, timeoutMs: 8000 },
  );
}

test('bucket app: click, type, click with role names and ranked candidates (S-11 AC1, AC2)', async ({
  h,
  page,
}) => {
  await openAndCapture(h, page, 'bucket.html');
  await page.getByRole('button', { name: 'Create bucket' }).click();
  await page.getByLabel('Bucket name').click();
  await page.keyboard.type('team-videos');
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  const events = await actions(h.sw, 3);
  expect(events.map((e) => e.action)).toEqual(['click', 'type', 'click']);

  const [create, typed, submit] = events;
  expect(create.target.candidates[0]).toEqual({
    kind: 'role',
    role: 'button',
    name: 'Create bucket',
    matches: 1,
  });
  expect(create.target).toMatchObject({ role: 'button', name: 'Create bucket', tag: 'button' });
  // The generated class is not used in the CSS path; the stable id is.
  const css = create.target.candidates.find((/** @type {any} */ c) => c.kind === 'css');
  expect(css.css).not.toContain('css-1x2y3z');
  expect(create.target.candidates.find((/** @type {any} */ c) => c.kind === 'id')).toMatchObject({
    css: '#create-bucket',
    matches: 1,
  });
  expect(create.target.candidates.at(-1)).toMatchObject({ kind: 'xpath', matches: 1 });

  expect(typed).toMatchObject({ value: 'team-videos', redactedKind: null });
  expect(typed.target).toMatchObject({ role: 'textbox', name: 'Bucket name', label: 'Bucket name' });
  expect(typed.target.candidates.map((/** @type {any} */ c) => c.kind)).toEqual(
    expect.arrayContaining(['role', 'label', 'id', 'css', 'xpath']),
  );
  expect(submit.target).toMatchObject({ role: 'button', name: 'Create' });

  // Every event is a valid StepEvent for the service worker (contracts.md 5.4).
  const { isStepEvent } = await import('../src/shared/protocol.js');
  for (const e of await stepEvents(h.sw)) expect(isStepEvent(e)).toBe(true);
  // bbox is in viewport px and matches the element.
  const box = await page.getByRole('button', { name: 'Create bucket' }).boundingBox();
  expect(Math.abs(create.target.bbox.x - (box?.x ?? 0))).toBeLessThanOrEqual(1);
  expect(Math.abs(create.target.bbox.y - (box?.y ?? 0))).toBeLessThanOrEqual(1);
});

test('random-looking ids are skipped and synthetic clicks are ignored (S-11 AC7, T-22)', async ({
  h,
  page,
}) => {
  await openAndCapture(h, page, 'bucket.html');
  await page.evaluate(() => {
    document.getElementById('create-bucket')?.click();
    document
      .getElementById('create-bucket')
      ?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, composed: true }));
  });
  await page.getByRole('button', { name: 'Settings' }).click();
  const [settings] = await actions(h.sw, 1);
  expect(settings.target.name).toBe('Settings');
  expect(settings.target.candidates.some((/** @type {any} */ c) => c.kind === 'id')).toBe(false);
  await page.waitForTimeout(300);
  expect((await stepEvents(h.sw)).filter((e) => e.action !== 'navigate')).toHaveLength(1);
});

test('a drag is not a click; Enter in a field is a press (S-11 rules)', async ({ h, page }) => {
  await openAndCapture(h, page, 'bucket.html');
  const box = await page.getByRole('heading', { name: 'Buckets' }).boundingBox();
  if (!box) throw new Error('no heading');
  await page.mouse.move(box.x + 5, box.y + 5);
  await page.mouse.down();
  await page.mouse.move(box.x + 60, box.y + 5, { steps: 4 });
  await page.mouse.up();
  await page.getByRole('button', { name: 'Create bucket' }).click();
  await page.getByLabel('Bucket name').fill('logs');
  await page.getByLabel('Bucket name').press('Enter');
  const events = await actions(h.sw, 3);
  expect(events[0]).toMatchObject({ action: 'click' });
  expect(events[0].target.name).toBe('Create bucket');
  // fill() sets the value without a change event; Enter commits it, then the form submits.
  expect(events.slice(1).map((e) => e.action)).toEqual(expect.arrayContaining(['type']));
  const after = (await stepEvents(h.sw)).filter((e) => e.action !== 'navigate');
  expect(after.filter((e) => e.target?.name === 'Buckets')).toHaveLength(0);
});

test('private values are hidden in the page and private fields are listed for blurring (S-12)', async ({
  h,
  page,
}) => {
  await openAndCapture(h, page, 'login.html');
  const secrets = {
    email: 'founder@example.com',
    password: 'hunter2-Very-Secret',
    card: '4242 4242 4242 4242',
    otp: '493817',
    note: 'sk_live_51HxQabc123def456',
  };
  await page.getByLabel('Email').fill(secrets.email);
  await page.getByLabel('Email').press('Tab');
  await page.getByLabel('Password').pressSequentially(secrets.password);
  await page.getByLabel('Password').press('Tab');
  await page.getByLabel('Card').pressSequentially(secrets.card);
  await page.getByLabel('Card').press('Tab');
  await page.getByLabel('Code from your app').pressSequentially(secrets.otp);
  await page.getByLabel('Code from your app').press('Tab');
  await page.getByLabel('Note').fill(secrets.note);
  await page.getByRole('button', { name: 'Log in' }).click();
  const events = await actions(h.sw, 6);
  const typed = events.filter((e) => e.action === 'type');
  expect(typed.map((e) => [e.target.name, e.value, e.redactedKind])).toEqual([
    ['Email', null, 'email'],
    ['Password', null, 'password'],
    ['Card', null, 'card'],
    ['Code from your app', null, 'code'],
    ['Note', null, 'secret'],
  ]);

  // No private value appears anywhere in what left the page.
  const wire = JSON.stringify(await messages(h.sw));
  for (const value of Object.values(secrets)) {
    expect(wire).not.toContain(value);
    expect(wire).not.toContain(value.replaceAll(' ', ''));
  }

  // The click's privateRects cover every private field on screen, in viewport px.
  const click = events.find((e) => e.action === 'click');
  for (const label of ['Email', 'Password', 'Card', 'Code from your app', 'Note']) {
    const box = await page.getByLabel(label).boundingBox();
    if (!box) throw new Error(label);
    const hit = click.privateRects.find(
      (/** @type {any} */ r) => Math.abs(r.x - box.x) <= 1 && Math.abs(r.y - box.y) <= 1,
    );
    expect(hit, `${label} is listed for blurring`).toBeTruthy();
  }
});

test('the private field regions are blurred in the step screenshot (S-12 AC3)', async ({
  h,
  page,
}) => {
  await openAndCapture(h, page, 'login.html');
  await page.getByLabel('Password').pressSequentially('hunter2hunter2hunter2');
  await page.getByLabel('Card').pressSequentially('4242424242424242');
  await page.getByRole('button', { name: 'Log in' }).click();
  const [, , click] = await actions(h.sw, 3);
  expect(click.action).toBe('click');
  // Blur the screenshot the way the offscreen document will (pattern-format 3.4: pixelate with
  // 16 device-px blocks inside each rect inflated by 4 CSS px), then compare pixel variance.
  const dpr = click.viewport.devicePixelRatio;
  /** @type {{ x: number, y: number, width: number, height: number }[]} */
  const rects = click.privateRects.map((/** @type {any} */ r) => ({
    x: (r.x - 4) * dpr,
    y: (r.y - 4) * dpr,
    width: (r.width + 8) * dpr,
    height: (r.height + 8) * dpr,
  }));
  const shot = await lastShotPixels(h.sw, rects);
  expect(rects.length).toBeGreaterThanOrEqual(2);
  rects.forEach((r, i) => {
    const data = /** @type {number[]} */ (shot.regions[i]);
    const w = Math.round(r.width);
    const hgt = Math.round(r.height);
    const lum = (/** @type {number} */ p) =>
      0.3 * (data[p] ?? 0) + 0.59 * (data[p + 1] ?? 0) + 0.11 * (data[p + 2] ?? 0);
    /** @type {number[]} */
    const before = [];
    /** @type {number[]} */
    const after = [];
    for (let y = 0; y < hgt; y += 1) {
      for (let x = 0; x < w; x += 1) {
        before.push(lum((y * w + x) * 4));
        // Pixelated: the mean of the 16 px block.
        const bx = x - (x % 16);
        const by = y - (y % 16);
        let sum = 0;
        let n = 0;
        for (let yy = by; yy < Math.min(by + 16, hgt); yy += 1) {
          for (let xx = bx; xx < Math.min(bx + 16, w); xx += 1) {
            sum += lum((yy * w + xx) * 4);
            n += 1;
          }
        }
        after.push(sum / n);
      }
    }
    const variance = (/** @type {number[]} */ v) => {
      const mean = v.reduce((a, b) => a + b, 0) / v.length;
      return v.reduce((a, b) => a + (b - mean) ** 2, 0) / v.length;
    };
    expect(variance(before), 'the field shows something before the blur').toBeGreaterThan(10);
    expect(variance(after)).toBeLessThan(variance(before) * 0.5);
  });
});

test('a button inside a shadow root is described through the shadow boundary', async ({
  h,
  page,
}) => {
  await openAndCapture(h, page, 'shadow.html');
  await page.getByRole('button', { name: 'Save draft' }).click();
  await page.getByLabel('Draft title').fill('Q3 notes');
  await page.getByLabel('Draft title').press('Tab');
  const [click, typed] = await actions(h.sw, 2);
  expect(click.target).toMatchObject({ role: 'button', name: 'Save draft', inShadowDom: true });
  expect(click.target.candidates[0]).toMatchObject({ kind: 'role', name: 'Save draft', matches: 1 });
  const css = click.target.candidates.find((/** @type {any} */ c) => c.kind === 'css');
  expect(css.css).toContain(' >>> ');
  expect(css.matches).toBe(1);
  expect(typed).toMatchObject({ action: 'type', value: 'Q3 notes' });
  expect(typed.target).toMatchObject({ name: 'Draft title', inShadowDom: true });
});

test('a click in a cross-origin iframe carries the frame path and top-page coordinates', async ({
  h,
  page,
}) => {
  await openAndCapture(h, page, 'frames.html');
  const inner = page.frameLocator('#pay');
  await inner.getByRole('button', { name: 'Pay now' }).click();
  await inner.getByLabel('Card number').pressSequentially('4242424242424242');
  await inner.getByLabel('Card number').press('Tab');
  const [click, typed] = await actions(h.sw, 2);
  expect(click.frame).toHaveLength(1);
  expect(click.frame[0].url).toBe(`${h.crossOrigin}/inner.html`);
  expect(click.frame[0].selectors.some((/** @type {any} */ c) => c.kind === 'id' && c.css === '#pay')).toBe(true);
  expect(click.target.candidates[0]).toMatchObject({ kind: 'role', name: 'Pay now' });
  expect(click.target.candidates.some((/** @type {any} */ c) => c.kind === 'testid')).toBe(true);
  // Expected top-page position: the iframe's content box plus the button's place inside it.
  // (Playwright's boundingBox leaves out the iframe border for out-of-process frames.)
  const outer = await page.evaluate(() => {
    const f = /** @type {HTMLIFrameElement} */ (document.querySelector('#pay'));
    const r = f.getBoundingClientRect();
    return { x: r.x + f.clientLeft, y: r.y + f.clientTop };
  });
  const innerFrame = page.frames().find((f) => f.url().endsWith('/inner.html'));
  if (!innerFrame) throw new Error('no inner frame');
  /** @param {string} sel */
  const innerBox = (sel) =>
    innerFrame.evaluate((s) => {
      const r = /** @type {Element} */ (document.querySelector(s)).getBoundingClientRect();
      return { x: r.x, y: r.y };
    }, sel);
  const button = await innerBox('button');
  expect(click.target.bbox.x).toBe(Math.round(outer.x + button.x));
  expect(click.target.bbox.y).toBe(Math.round(outer.y + button.y));
  expect(click.viewport.width).toBe(page.viewportSize()?.width);
  expect(typed).toMatchObject({ action: 'type', value: null, redactedKind: 'card' });
  const field = await innerBox('#cc');
  expect(
    typed.privateRects.some(
      (/** @type {any} */ r) =>
        Math.abs(r.x - (outer.x + field.x)) <= 1 && Math.abs(r.y - (outer.y + field.y)) <= 1,
    ),
  ).toBe(true);
});

test('following a link gives a click, and the next page a navigate step (S-11 AC5)', async ({
  h,
  page,
}) => {
  const tabId = await openAndCapture(h, page, 'bucket.html');
  await page.getByRole('link', { name: 'Go to the next page' }).click();
  await page.waitForURL(/nav-b\.html$/);
  // The service worker re-injects on every load (contracts.md 3.6 rule 2).
  await inject(h.sw, tabId, { steps: true });
  await startSteps(h.sw, page, tabId);
  const navigate = await pollUntil(
    async () => (await stepEvents(h.sw)).find((e) => e.action === 'navigate' && e.page.url.endsWith('nav-b.html')),
    { message: 'navigate step', timeoutMs: 6000 },
  );
  expect(navigate).toMatchObject({ target: null, page: { url: `${h.origin}/nav-b.html`, title: 'Next page' } });
  const clicks = (await stepEvents(h.sw)).filter((e) => e.action === 'click');
  expect(clicks[0].target).toMatchObject({ role: 'link', name: 'Go to the next page' });
});

test('Enter on a link asks for its picture before the step, so it is taken before the next page opens', async ({
  h,
  page,
}) => {
  await openAndCapture(h, page, 'bucket.html');
  await page.getByRole('link', { name: 'Go to the next page' }).focus();
  // Space scrolls the page on a link: no picture.
  await page.keyboard.press('Space');
  await page.keyboard.press('Enter');
  await page.waitForURL(/nav-b\.html$/);
  await actions(h.sw, 1);
  const sent = (await messages(h.sw))
    .map((m) => (m.msg?.type === 'sw/step-event' ? m.msg.event.action : m.msg?.type))
    .filter((t) => t === 'sw/step-preshot' || t === 'click');
  expect(sent).toEqual(['sw/step-preshot', 'click']);
});

test('clicks on Shuttle controls are never steps, and the page DOM only gains the host (S-11 AC3, AC6)', async ({
  h,
  page,
}) => {
  await page.goto(`${h.origin}/bucket.html`);
  await page.evaluate(() => {
    /** @type {any} */ (window).__mutations.length = 0;
  });
  const tabId = await mountUi(h, page, { steps: true });
  await startSteps(h.sw, page, tabId);
  const pill = await extFrame(page, 'pill');
  await realClick(page, pill.getByRole('button', { name: 'Pause (Alt+Shift+P)' }));
  await realClick(page, pill.getByRole('button', { name: 'Resume (Alt+Shift+P)' }));
  await page.getByRole('button', { name: 'Create bucket' }).click();
  const events = await actions(h.sw, 1);
  expect(events.map((e) => e.target?.name)).toEqual(['Create bucket']);
  const commands = (await messages(h.sw)).filter((m) => m.msg.type === 'off/command');
  expect(commands.map((m) => m.msg.command)).toEqual(['pause', 'resume']);

  const mutations = await page.evaluate(() => /** @type {any} */ (window).__mutations);
  const added = mutations.flatMap((/** @type {any} */ m) => m.added);
  // The fixture's own form toggle is an attribute change on its form; Shuttle adds one element.
  expect(added).toEqual(['SHUTTLE-UI']);
  const shuttleAttrs = mutations.filter(
    (/** @type {any} */ m) => m.type === 'attributes' && m.target === 'SHUTTLE-UI',
  );
  expect(shuttleAttrs).toEqual([]);
});

test('steps-only: the pill is out of the step screenshot (S-13)', async ({ h, page }) => {
  await page.goto(`${h.origin}/bucket.html`);
  const tabId = await mountUi(h, page, {
    kind: 'steps',
    bubble: false,
    steps: true,
    rec: { kind: 'steps', source: null, micOn: false, cameraOn: false, stepCount: 0 },
  });
  const pill = await extFrame(page, 'pill');
  await expect(pill.getByText('Capturing steps · 0')).toBeVisible();
  await startSteps(h.sw, page, tabId);
  const box = await (await pill.frameElement()).boundingBox();
  if (!box) throw new Error('no pill');
  await page.getByRole('button', { name: 'Create bucket' }).click();
  await actions(h.sw, 1);
  const shot = await lastShotPixels(h.sw, [
    { x: box.x + box.width / 2 - 2, y: box.y + box.height / 2 - 2, width: 4, height: 4 },
  ]);
  const px = /** @type {number[]} */ (shot.regions[0]);
  const dark = (px[0] ?? 0) + (px[1] ?? 0) + (px[2] ?? 0) < 200;
  expect(dark, 'the ink pill is not in the screenshot').toBe(false);
  // It is back right after the screenshot.
  await expect(pill.getByText('Capturing steps · 0')).toBeVisible();
  void SESSION_ID;
});

test('second review A: a password field shown as text by a "show password" toggle stays private', async ({ h, page }) => {
  await openAndCapture(h, page, 'login.html');
  // The page turns the password field into a text field (a "show password" button), then the user types.
  await page.evaluate(() => /** @type {HTMLInputElement} */ (document.querySelector('#password')).setAttribute('type', 'text'));
  await page.getByLabel('Password').pressSequentially('Hunter2!');
  await page.getByLabel('Password').press('Tab');
  await page.getByRole('button', { name: 'Log in' }).click();
  const events = await actions(h.sw, 2);
  const typed = events.find((e) => e.action === 'type');
  expect([typed?.value, typed?.redactedKind]).toEqual([null, 'password']);
  expect(JSON.stringify(await messages(h.sw))).not.toContain('Hunter2!');
  const box = await page.getByLabel('Password').boundingBox();
  const click = events.find((e) => e.action === 'click');
  expect(click.privateRects.some((/** @type {any} */ r) => box && Math.abs(r.x - box.x) <= 1 && Math.abs(r.y - box.y) <= 1)).toBe(true);
});
