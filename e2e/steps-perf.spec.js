// @ts-check
/**
 * Second review D: the step script runs on the page's main thread, so a page with very many
 * elements must not make every step slow. `privateRects` makes one pass (no `.labels` walk per
 * field) and stops at its time budget; a step whose blur is not finished gets no picture.
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from './fixtures.js';

const CORE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'page', 'steps-core.js');

test('review D: a 30 000-element page with labelled fields is scanned within the budget, and an over-budget scan says so', async ({ context }) => {
  const page = await context.newPage();
  const core = await readFile(CORE, 'utf8');
  await page.route('http://perf.test/**', (route) =>
    route.request().url().endsWith('/steps-core.js')
      ? route.fulfill({ contentType: 'text/javascript', body: core })
      : route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' }),
  );
  await page.goto('http://perf.test/');
  const result = await page.evaluate(async () => {
    const m = /** @type {typeof import('../src/page/steps-core.js')} */ (await import(/* @vite-ignore */ `${location.origin}/steps-core.js`));
    const frag = document.createDocumentFragment();
    for (let i = 0; i < 7500; i += 1) {
      const d = document.createElement('div');
      d.innerHTML = `<span>Row</span><label for="f${i}">Field ${i}</label><input id="f${i}"><button>Open</button>`;
      frag.append(d);
    }
    const pw = document.createElement('input');
    pw.type = 'password';
    frag.prepend(pw);
    document.body.append(frag);
    // Layout happens once anyway on a real page; the scan itself is what is measured.
    void document.body.offsetHeight;
    void document.querySelector('button')?.getBoundingClientRect();
    const t0 = performance.now();
    const top = m.topRects();
    const scanMs = performance.now() - t0;
    const t1 = performance.now();
    m.describeTarget(/** @type {Element} */ (document.querySelectorAll('button')[5]));
    const describeMs = performance.now() - t1;
    // Over the budget, the scan stops and says it is not complete (the step then gets no picture).
    const big = m.topRects(0);
    return { scanMs, describeMs, complete: top.complete, rects: top.rects.length, bigComplete: big.complete };
  });
  console.log(JSON.stringify(result));
  expect(result.complete).toBe(true);
  expect(result.rects).toBeGreaterThanOrEqual(1);
  expect(result.scanMs).toBeLessThan(250);
  expect(result.describeMs).toBeLessThan(3000);
  expect(result.bigComplete).toBe(false);
});

test('more private fields than a picture can have blurred (500): the scan says it is not complete', async ({ context }) => {
  const page = await context.newPage();
  const core = await readFile(CORE, 'utf8');
  await page.route('http://perf.test/**', (route) =>
    route.request().url().endsWith('/steps-core.js')
      ? route.fulfill({ contentType: 'text/javascript', body: core })
      : route.fulfill({ contentType: 'text/html', body: '<!doctype html><body style="font-size: 0"></body>' }),
  );
  await page.goto('http://perf.test/');
  const result = await page.evaluate(async () => {
    const m = /** @type {typeof import('../src/page/steps-core.js')} */ (await import(/* @vite-ignore */ `${location.origin}/steps-core.js`));
    const add = (/** @type {number} */ n) => {
      for (let i = 0; i < n; i += 1) {
        const el = document.createElement('input');
        el.type = 'password';
        el.style.cssText = 'width: 10px; height: 10px; padding: 0; border: 0';
        document.body.append(el);
      }
      const { complete, rects } = m.topRects(5000);
      return { complete, rects: rects.length };
    };
    return [add(500), add(1)];
  });
  expect(result).toEqual([{ complete: true, rects: 500 }, { complete: false, rects: 500 }]);
});
