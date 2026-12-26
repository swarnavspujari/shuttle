// @ts-check
/**
 * Step pictures when the page changes under them (pattern-format 3.4): a view of a single-page app
 * that opens, scrolls or shows a private field between the moment the blur is worked out and the
 * picture. Private fields are striped in `spa.html`: the stripes must never be in a stored picture.
 */

import { startFakeServer } from './fake-server.mjs';
import { expect, test } from './fixtures.js';
import { ask, openSender, tabIdOf, waitForRec } from './recorder-driver.js';
import { delay } from './util.js';

/** @typedef {import('@playwright/test').Page} Page */

/** @type {import('./fake-server.mjs').FakeServer} */
let server;
test.beforeEach(async () => {
  server = await startFakeServer();
});
test.afterEach(async () => {
  await server.stop();
});

/**
 * Records `act` on a fixture page (steps only) and measures every stored picture.
 * @param {{ context: import('@playwright/test').BrowserContext, extensionId: string, serviceWorker: import('@playwright/test').Worker }} f
 * @param {string} path
 * @param {(page: Page) => Promise<void>} act
 */
async function record({ context, extensionId, serviceWorker }, path, act) {
  const page = await context.newPage();
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto(`${server.origin}${path}`);
  const tabId = await tabIdOf(serviceWorker, `${server.origin}/pages/`);
  const popup = await openSender(context, extensionId, 'popup');
  const { sessionId, videoId } = await ask(popup, 'sw', 'sw/rec-start', {
    options: { kind: 'steps', source: null, camera: false, cameraDeviceId: null, mic: false, micDeviceId: null, tabAudio: false, captureSteps: true, quality: 'standard', countdown: false, keepHere: false },
    tabId,
    streamId: null,
  });
  await waitForRec(popup, (r) => r?.state === 'recording', 'recording');
  await page.bringToFront();
  await delay(2200);
  await act(page);
  await delay(1200);
  await ask(popup, 'offscreen', 'off/command', { sessionId, command: 'stop', reason: 'stopped' });
  await waitForRec(popup, (r) => r === null, 'idle');
  const steps = await popup.evaluate(async (id) => {
    const list = await (await import(chrome.runtime.getURL('src/store/db.js'))).getSteps(id);
    const root = await navigator.storage.getDirectory();
    const out = [];
    for (const s of list) {
      const step = { action: s.action, name: s.target?.name ?? null, picture: Boolean(s.shotFile), private: 0, a: 0, b: 0 };
      out.push(step);
      if (!s.shotFile) continue;
      const dir = await (await (await root.getDirectoryHandle('videos')).getDirectoryHandle(id)).getDirectoryHandle('steps');
      const bitmap = await createImageBitmap(await (await dir.getFileHandle(s.shotFile)).getFile());
      const ctx = /** @type {OffscreenCanvasRenderingContext2D} */ (new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d'));
      ctx.drawImage(bitmap, 0, 0);
      const px = ctx.getImageData(0, 0, bitmap.width, bitmap.height).data;
      const total = px.length / 4;
      let a = 0;
      let b = 0;
      for (let i = 0; i < px.length; i += 4) {
        const red = px[i] ?? 0;
        const green = px[i + 1] ?? 0;
        const blue = px[i + 2] ?? 0;
        if ((red > 195 && green < 60 && blue > 195) || (red < 60 && green > 195 && blue < 60)) step.private += 1;
        else if (red > 200 && blue < 140) a += 1;
        else if (red < 100 && blue > 150) b += 1;
      }
      step.a = a / total;
      step.b = b / total;
    }
    return out;
  }, videoId);
  console.log(steps.map((s) => `${s.action} "${s.name}" ${s.picture ? `private=${s.private} a=${s.a.toFixed(2)} b=${s.b.toFixed(2)}` : 'no picture'}`).join(' | '));
  return steps;
}

/** @type {Record<string, (page: Page) => Promise<void>>} */
const ACTIONS = {
  'Enter on a link': async (page) => {
    await page.locator('#link').focus();
    await page.keyboard.press('Enter');
  },
  'Enter in a field': async (page) => {
    await page.locator('#q').focus();
    await page.keyboard.press('Enter');
  },
  'Space on a button': async (page) => {
    await page.locator('#send').focus();
    await page.keyboard.press('Space');
  },
  'a 0 ms click': (page) => page.locator('#link').click(),
};

for (const [name, act] of Object.entries(ACTIONS)) {
  for (const query of ['', '?url=0', '?change=scroll', '?change=late']) {
    test(`${name}${query}: no stored picture shows a private field of the view it opens`, async ({ context, extensionId, serviceWorker }) => {
      const steps = await record({ context, extensionId, serviceWorker }, `/pages/spa.html${query}`, async (page) => {
        for (let i = 0; i < 4; i += 1) {
          await page.evaluate(() => /** @type {any} */ (window).showA());
          await delay(700);
          await act(page);
          await delay(900);
        }
      });
      const own = steps.filter((s) => s.action === 'click' || s.action === 'press');
      expect(own.length).toBe(4);
      for (const s of steps) expect(s.private, `${s.action} "${s.name}"`).toBeLessThan(20);
      // A new address is another page: the step has a picture of its own page or none.
      if (query === '') for (const s of own) expect(s.b, `${s.action} "${s.name}"`).toBeLessThan(0.01);
    });
  }
}

test('a held Enter and an Enter the page cancels: no private field, and the next step has its own picture', async ({ context, extensionId, serviceWorker }) => {
  const steps = await record({ context, extensionId, serviceWorker }, '/pages/spa.html?url=0', async (page) => {
    // The page cancels this Enter; it goes on repeating while the key is held.
    await page.locator('#stay').focus();
    for (let i = 0; i < 6; i += 1) {
      await page.keyboard.down('Enter');
      await delay(40);
    }
    await page.keyboard.up('Enter');
    await delay(900);
    await page.locator('#link').focus();
    await page.keyboard.down('Enter');
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
  });
  for (const s of steps) expect(s.private, `${s.action} "${s.name}"`).toBeLessThan(20);
  expect(steps.some((s) => s.action === 'click' && s.name === 'Open view B' && s.picture)).toBe(true);
});

test('a click right after a page opened never gets the picture of the page before', async ({ context, extensionId, serviceWorker }) => {
  const steps = await record({ context, extensionId, serviceWorker }, '/pages/shot-a.html', async (page) => {
    // A person's click on the link: its picture is under 0.5 s old when the next page is clicked.
    await page.getByRole('link').first().click({ delay: 90 });
    await page.waitForURL(/shot-b/);
    await serviceWorker.evaluate(async () => {
      const [tab] = await chrome.tabs.query({ active: true });
      for (let i = 0; i < 60; i += 1) {
        const [r] = await chrome.scripting.executeScript({ target: { tabId: tab?.id ?? 0 }, func: () => Boolean(/** @type {any} */ (globalThis).shuttleStepsLoaded) });
        if (r?.result) return;
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
    });
    await page.evaluate(() => document.body.append(Object.assign(document.createElement('button'), { textContent: 'New key' })));
    await delay(60);
    await page.locator('button').click();
  });
  const clicks = steps.filter((s) => s.action === 'click');
  expect(clicks.length).toBe(2);
  expect(clicks[0]?.a).toBeGreaterThan(0.5);
  expect(clicks[1]?.a).toBeLessThan(0.05);
});

test('Enter in a search box without a form that opens another view: the typed step never gets that view\'s picture', async ({ context, extensionId, serviceWorker }) => {
  const steps = await record({ context, extensionId, serviceWorker }, '/pages/spa.html', async (page) => {
    for (const text of ['', 'shoes']) {
      await page.evaluate(() => /** @type {any} */ (window).showA());
      await delay(900);
      await page.locator('#find').focus();
      if (text) await page.keyboard.type(text, { delay: 60 });
      await delay(400);
      await page.keyboard.press('Enter');
      await delay(900);
    }
  });
  const own = steps.filter((s) => s.name === 'Find');
  expect(own.length).toBeGreaterThan(0);
  for (const s of own) expect(s.b, `${s.action} "${s.name}"`).toBeLessThan(0.01);
  for (const s of steps) expect(s.private, `${s.action} "${s.name}"`).toBeLessThan(20);
});

/** A click as a person makes it. @param {Page} page @param {string} selector */
async function press(page, selector) {
  await page.locator(selector).click({ delay: 90 });
}

// Restyling that moves no private field: a library that restyles <html> on every frame, a widget that
// scrolls by itself, a field whose wrapper gets another class when the focus leaves it.
for (const query of ['', '?every=html', '?every=scroll']) {
  test(`every step has its picture on a page that is restyled${query}`, async ({ context, extensionId, serviceWorker }) => {
    const steps = await record({ context, extensionId, serviceWorker }, `/pages/restyle.html${query}`, async (page) => {
      for (const [selector, text] of /** @type {const} */ ([['#user', 'jane'], ['#plain', ''], ['#password', 'hunter22'], ['#submit', '']])) {
        await press(page, selector);
        if (text) await page.keyboard.type(text, { delay: 60 });
        await delay(1000);
      }
    });
    expect(steps.filter((s) => s.action !== 'navigate').map((s) => [s.action, s.name, s.picture])).toEqual([
      ['type', 'User name', true],
      ['click', 'Refresh', true],
      ['type', 'Password', true],
      ['click', 'Log in', true],
    ]);
    for (const s of steps) expect(s.private, `${s.action} "${s.name}"`).toBeLessThan(20);
  });
}

// A restyle that moves or shows a private field exactly while the picture is taken: undone by the page,
// by a transition or an animation before the page is asked again; for good; or hidden before and after.
for (const move of ['jump', 'slide', 'bounce', 'stay', 'reveal']) {
  for (const every of ['', '&every=html']) {
    test(`a restyle that moves a private field during the picture (${move}${every}): it is never in a stored picture unblurred`, async ({ context, extensionId, serviceWorker }) => {
      const steps = await record({ context, extensionId, serviceWorker }, `/pages/restyle.html?move=${move}${every}`, async (page) => {
        // Every other capture: the field moves right before it, and is back right after it.
        await serviceWorker.evaluate(() => {
          const wait = (/** @type {number} */ ms) => new Promise((resolve) => setTimeout(resolve, ms));
          const real = chrome.tabs.captureVisibleTab.bind(chrome.tabs);
          let n = 0;
          /** @type {any} */ (chrome.tabs).captureVisibleTab = async (/** @type {number} */ windowId, /** @type {any} */ options) => {
            n += 1;
            if (n % 2 === 0) return real(windowId, options);
            const [tab] = await chrome.tabs.query({ active: true, windowId });
            await chrome.scripting.executeScript({ target: { tabId: tab?.id ?? 0 }, world: 'MAIN', func: () => /** @type {any} */ (window).move(300) });
            await wait(180);
            const png = await real(windowId, options);
            await wait(500);
            return png;
          };
        });
        for (const selector of ['#submit', '#plain', '#plain', '#submit']) {
          await press(page, selector);
          await delay(2600);
        }
      });
      expect(steps.filter((s) => s.action === 'click').length).toBe(4);
      for (const s of steps) expect(s.private, `${s.action} "${s.name}"`).toBeLessThan(20);
      // The second try gives a picture.
      expect(steps.filter((s) => s.picture).length).toBeGreaterThan(1);
    });
  }
}

test('pinch-zoom: no picture while the page is zoomed in, and pictures again after it', async ({ context, extensionId, serviceWorker }) => {
  const steps = await record({ context, extensionId, serviceWorker }, '/pages/restyle.html', async (page) => {
    const cdp = await context.newCDPSession(page);
    await page.locator('#plain').focus();
    for (const pageScaleFactor of [1.6, 1]) {
      await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor });
      expect(await page.evaluate(() => visualViewport?.scale)).toBeCloseTo(pageScaleFactor, 2);
      await delay(700);
      await page.keyboard.press('Enter');
      await delay(1200);
    }
  });
  for (const s of steps) expect(s.private, `${s.action} "${s.name}"`).toBeLessThan(20);
  expect(steps.filter((s) => s.action === 'click').map((s) => s.picture)).toEqual([false, true]);
});

for (const zoom of [0.8, 1.25]) {
  test(`browser zoom ${zoom * 100}%: pictures are kept, private fields blurred`, async ({ context, extensionId, serviceWorker }) => {
    const steps = await record({ context, extensionId, serviceWorker }, '/pages/restyle.html', async (page) => {
      const before = await page.evaluate(() => devicePixelRatio);
      await serviceWorker.evaluate(async (z) => {
        const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
        await chrome.tabs.setZoom(/** @type {number} */ (tab?.id), z);
      }, zoom);
      await delay(900);
      expect((await page.evaluate(() => devicePixelRatio)) / before).toBeCloseTo(zoom, 2);
      for (const selector of ['#plain', '#other']) {
        await page.locator(selector).focus();
        await page.keyboard.press('Enter');
        await delay(1200);
      }
    });
    const clicks = steps.filter((s) => s.action === 'click');
    expect(clicks.map((s) => s.picture)).toEqual([true, true]);
    for (const s of steps) expect(s.private, `${s.action} "${s.name}"`).toBeLessThan(20);
  });
}

// A same-site frame that is scaled, turned or mirrored, itself or by an element around it.
for (const [where, style] of /** @type {const} */ ([
  ['frame', ''],
  ['frame', 'transform: translate(40px, 30px)'],
  ['frame', 'transform: scale(0.7)'],
  ['frame', 'transform: rotate(180deg)'],
  ['frame', 'rotate: 25deg'],
  ['frame', 'zoom: 0.7'],
  ['frame', 'padding: 30px'],
  ['outer', 'transform: scale(0.7)'],
  ['outer', 'transform: scaleX(-1)'],
  ['outer', 'scale: 1.3'],
  ['outer', 'transform: rotate(-20deg)'],
  ['outer', 'zoom: 1.3'],
])) {
  test(`a private field in a same-site frame (${where} "${style}") is blurred where it shows`, async ({ context, extensionId, serviceWorker }) => {
    const steps = await record({ context, extensionId, serviceWorker }, `/pages/framed.html?${where}=${encodeURIComponent(style)}`, async (page) => {
      await page.locator('#plain').focus();
      await page.keyboard.press('Enter');
      await delay(900);
    });
    expect(steps.filter((s) => s.action === 'click').map((s) => s.picture)).toEqual([true]);
    for (const s of steps) expect(s.private, `${s.action} "${s.name}"`).toBeLessThan(20);
  });
}

test('a private field in frames nested deeper than Shuttle looks is covered with its frame', async ({ context, extensionId, serviceWorker }) => {
  const steps = await record({ context, extensionId, serviceWorker }, '/pages/framed.html', async (page) => {
    await page.evaluate(() => {
      const frame = /** @type {HTMLIFrameElement} */ (document.querySelector('iframe'));
      let html = frame.srcdoc;
      for (let i = 0; i < 6; i += 1) {
        const inner = html.replaceAll('&', '&amp;').replaceAll('"', '&quot;');
        html = `<body style="margin: 0"><iframe style="border: 0; display: block; width: 600px; height: 300px" srcdoc="${inner}"></iframe>`;
      }
      frame.srcdoc = html;
    });
    await delay(1500);
    expect(page.frames().length).toBeGreaterThanOrEqual(8);
    await page.locator('#plain').focus();
    await page.keyboard.press('Enter');
    await delay(900);
  });
  expect(steps.filter((s) => s.action === 'click').map((s) => s.picture)).toEqual([true]);
  for (const s of steps) expect(s.private, `${s.action} "${s.name}"`).toBeLessThan(20);
});
