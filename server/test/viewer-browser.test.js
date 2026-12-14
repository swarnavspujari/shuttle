// @ts-check
/**
 * S-17 AC9 and viewer.js in a real browser (Playwright Chromium) against test/node-host.js:
 * the gate posts only `key=`, shows "Checking…", and the page then works under the strict CSP
 * (Trusted Types on) with no console errors. Skipped when Playwright or Chromium is missing.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pbkdf2Sync, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { startTestServer } from './node-host.js';

/** @type {any} */
let chromium = null;
try {
  ({ chromium } = await import('playwright'));
} catch {
  chromium = null;
}

const PATTERN = readFileSync(new URL('./fixtures/pattern.json', import.meta.url), 'utf8');
const AI = readFileSync(new URL('./fixtures/ai.md', import.meta.url), 'utf8');

test('S-17 AC9: viewer.js derives the key, posts only key=, then the unlocked page works', { skip: !chromium && 'Playwright is not installed', timeout: 240_000 }, async (t) => {
  /** @type {any} */
  let browser;
  try {
    browser = await chromium.launch({ channel: 'chromium' });
  } catch {
    try {
      browser = await chromium.launch();
    } catch {
      t.skip('Chromium is not installed for Playwright');
      return;
    }
  }
  const s = await startTestServer({ port: 0 });
  try {
    const auth = { Authorization: `Bearer ${s.ownerKey}` };
    const salt = randomBytes(16).toString('base64url');
    const key = pbkdf2Sync('k7m2x9qp4tfa', Buffer.from(salt, 'base64url'), 600000, 32, 'sha256').toString('base64url');
    const id = 'v_' + randomBytes(16).toString('base64url');
    let res = await fetch(`${s.origin}/api/videos`, {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, title: 'Browser test', kind: 'steps', link: { password: { salt, iterations: 600000, key } } }),
    });
    const { video } = await res.json();
    /** @param {string} name @param {string} body @param {string} type */
    const put = (name, body, type) => fetch(`${s.origin}/api/videos/${id}/files/${name}`, { method: 'PUT', headers: { ...auth, 'Content-Type': type }, body });
    assert.equal((await put('pattern.json', PATTERN, 'application/json')).status, 200);
    assert.equal((await put('ai.md', AI, 'text/markdown')).status, 200);

    const ctx = await browser.newContext();
    await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: s.origin });
    const page = await ctx.newPage();
    page.setDefaultTimeout(90_000); // PBKDF2 600,000 rounds is slow when the whole suite runs at once
    /** @type {string[]} */
    const problems = [];
    page.on('console', (/** @type {any} */ m) => {
      if (m.type() === 'error' && !/status of 401/.test(m.text())) problems.push(m.text());
    });
    page.on('pageerror', (/** @type {any} */ e) => problems.push(String(e)));
    /** @type {string[]} */
    const posted = [];
    page.on('request', (/** @type {any} */ r) => {
      if (r.method() === 'POST' && r.url().endsWith('/unlock')) posted.push(r.postData() || '');
    });

    // Record every busy state of the button, however short (it ends when the page navigates).
    /** @type {string[]} */
    const busyLabels = [];
    await page.exposeFunction('reportBusy', (/** @type {string} */ label) => busyLabels.push(label));
    await page.addInitScript(() => {
      new MutationObserver(() => {
        const b = document.querySelector('[data-gate-submit][aria-busy="true"]');
        if (b) /** @type {any} */ (window).reportBusy(b.textContent);
      }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['aria-busy'] });
    });
    await page.goto(`${s.origin}/v/${video.slug}`);
    assert.equal(await page.title(), 'Password needed');
    await page.fill('#gate-password', 'K7M2-X9QP-4TFA');
    await page.click('[data-gate-submit]');
    await page.waitForSelector('h1.v-title');
    assert.ok(busyLabels.some((l) => /Checking…/.test(l)), `busy labels: ${JSON.stringify(busyLabels)}`);
    assert.equal(posted.length, 1);
    assert.match(posted[0], /^key=[A-Za-z0-9_-]{43}$/);
    assert.equal(posted[0], `key=${key}`, 'the browser derived the same key as Node pbkdf2Sync');
    assert.equal(await page.textContent('h1.v-title'), 'Browser test');

    // Steps page: Copy for AI copies the AI text and shows the toast.
    await page.click('.v-actions [data-copy-ai]');
    await page.waitForSelector('.n-toast');
    assert.equal(await page.textContent('.n-toast'), 'Copied for AI. Paste it into your AI.');
    assert.equal((await page.evaluate(() => navigator.clipboard.readText())).replace(/\r\n/g, '\n'), AI, 'the clipboard holds ai.md (Windows turns line ends into CRLF)');
    assert.equal(problems.length, 0, problems.join('\n'));

    // Wrong password: 401 page with the error, field focused and empty.
    const ctx2 = await browser.newContext();
    const p2 = await ctx2.newPage();
    p2.setDefaultTimeout(90_000);
    await p2.goto(`${s.origin}/v/${video.slug}`);
    await p2.fill('#gate-password', 'wrong-password');
    await Promise.all([p2.waitForNavigation(), p2.click('[data-gate-submit]')]);
    assert.equal(await p2.textContent('#gate-error'), "That password isn't right. Check it and try again.");
    assert.equal(await p2.inputValue('#gate-password'), '');
    assert.equal(await p2.evaluate(() => document.activeElement && document.activeElement.id), 'gate-password');
    await ctx2.close();
    await ctx.close();
  } finally {
    await browser.close();
    await s.stop();
  }
});
