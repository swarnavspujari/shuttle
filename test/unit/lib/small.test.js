// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { retryDelay } from '../../../src/lib/backoff.js';
import { base64url, isVideoId, newStepId, newVideoId } from '../../../src/lib/ids.js';
import { bubbleRect, clampBubble, TAB_BUBBLE_DIAMETER } from '../../../src/lib/layout.js';
import { autoTitle, safeFileName, titleToSend } from '../../../src/lib/names.js';
import { fullPartsAvailable, partCount, partRange } from '../../../src/lib/parts.js';
import { cleanLine, stripControl, truncate } from '../../../src/lib/text.js';
import { hostOf, isRestrictedUrl, normalizeServerOrigin, serverLinkOrNull } from '../../../src/lib/urls.js';
import { peaksToPath } from '../../../src/lib/waveform.js';

test('base64url matches Node for every tail length and uses the url alphabet', () => {
  for (let n = 0; n < 40; n++) {
    const bytes = Uint8Array.from({ length: n }, (_, i) => (i * 37 + 250) & 255);
    assert.equal(base64url(bytes), Buffer.from(bytes).toString('base64url'));
  }
  assert.equal(base64url(Uint8Array.of(0xfb, 0xff)), '-_8');
});

test('ids: video id is v_ + 22 characters, step id is s_ + 10, wrong sizes throw', () => {
  const id = newVideoId(Uint8Array.from({ length: 16 }, (_, i) => i * 16));
  assert.match(id, /^v_[A-Za-z0-9_-]{22}$/);
  assert.equal(isVideoId(id), true);
  assert.equal(isVideoId('v_short'), false);
  assert.equal(isVideoId(5), false);
  assert.match(newStepId(Uint8Array.from({ length: 8 }, (_, i) => i * 31)), /^s_[A-Za-z0-9_-]{10}$/);
  assert.throws(() => newVideoId(new Uint8Array(15)), RangeError);
  assert.throws(() => newStepId(new Uint8Array(9)), RangeError);
});

test('parts: part n covers [(n-1)*size, n*size), counts and full parts (contracts 9.1)', () => {
  const size = 8 * 1024 * 1024;
  assert.deepEqual(partRange(1, size), { start: 0, end: size });
  assert.deepEqual(partRange(3, size), { start: 2 * size, end: 3 * size });
  assert.deepEqual(partRange(3, size, 2 * size + 5), { start: 2 * size, end: 2 * size + 5 });
  assert.throws(() => partRange(0, size), RangeError);
  assert.equal(partCount(0, size), 0);
  assert.equal(partCount(1, size), 1);
  assert.equal(partCount(size, size), 1);
  assert.equal(partCount(size + 1, size), 2);
  assert.equal(fullPartsAvailable(size - 1, size), 0);
  assert.equal(fullPartsAvailable(2 * size + 9, size), 2);
  assert.equal(fullPartsAvailable(0, size), 0);
});

test('backoff: min(60 s, 1 s x 2^attempts) plus up to 20% jitter (contracts 9.1)', () => {
  assert.equal(retryDelay(0, 0), 1000);
  assert.equal(retryDelay(1, 0), 2000);
  assert.equal(retryDelay(3, 0), 8000);
  assert.equal(retryDelay(10, 0), 60_000);
  assert.equal(retryDelay(100, 0), 60_000);
  assert.equal(retryDelay(0, 1), 1200);
  assert.equal(retryDelay(2, 0.5), 4400);
  assert.equal(retryDelay(-3, 0), 1000);
});

test('urls: restricted pages (screens 1.5)', () => {
  for (const url of ['chrome://extensions', 'edge://settings', 'about:blank', 'chrome-extension://abc/x.html', 'view-source:https://a.test', 'devtools://devtools/bundled/x', 'https://chromewebstore.google.com/detail/x', 'https://chrome.google.com/webstore', '', 'not a url']) {
    assert.equal(isRestrictedUrl(url), true, url);
  }
  assert.equal(isRestrictedUrl(undefined), true);
  assert.equal(isRestrictedUrl('https://dash.cloudflare.com/login'), false);
  assert.equal(isRestrictedUrl('file:///C:/a.html'), false);
});

test('urls: server origin must be https, localhost may use http (S-08 AC3)', () => {
  assert.deepEqual(normalizeServerOrigin('https://shuttle.acme.workers.dev'), { ok: true, origin: 'https://shuttle.acme.workers.dev' });
  assert.deepEqual(normalizeServerOrigin('  https://shuttle.acme.workers.dev/some/path?x=1#y  '), { ok: true, origin: 'https://shuttle.acme.workers.dev' });
  assert.deepEqual(normalizeServerOrigin('http://localhost:8787'), { ok: true, origin: 'http://localhost:8787' });
  assert.deepEqual(normalizeServerOrigin('http://127.0.0.1:8787/'), { ok: true, origin: 'http://127.0.0.1:8787' });
  assert.deepEqual(normalizeServerOrigin('http://example.com'), { ok: false, reason: 'not-https' });
  assert.deepEqual(normalizeServerOrigin('http://localhost.evil.com'), { ok: false, reason: 'not-https' });
  assert.deepEqual(normalizeServerOrigin('shuttle.acme.workers.dev'), { ok: false, reason: 'not-url' });
  assert.deepEqual(normalizeServerOrigin(''), { ok: false, reason: 'not-url' });
  assert.deepEqual(normalizeServerOrigin('ftp://files.example.com'), { ok: false, reason: 'not-url' });
  assert.deepEqual(normalizeServerOrigin('https://user:pw@shuttle.acme.workers.dev'), { ok: false, reason: 'not-url' });
});

test('urls: plain http only for the two local hosts on the CSP port; reviewer PoC inputs', () => {
  const ok = (/** @type {string} */ origin) => ({ ok: true, origin });
  const notHttps = { ok: false, reason: 'not-https' };
  const notUrl = { ok: false, reason: 'not-url' };
  assert.deepEqual(normalizeServerOrigin('http://localhost.evil.com'), notHttps);
  assert.deepEqual(normalizeServerOrigin('http://127.0.0.1.nip.io'), notHttps);
  assert.deepEqual(normalizeServerOrigin('http://[::1]:8787'), notHttps);
  assert.deepEqual(normalizeServerOrigin('HTTP://LOCALHOST:8787'), ok('http://localhost:8787'));
  assert.deepEqual(normalizeServerOrigin('https://a@b.example'), notUrl);
  assert.deepEqual(normalizeServerOrigin('http://0x7f.1:8787'), notHttps);
  assert.deepEqual(normalizeServerOrigin('http://localhost.:8787'), notHttps);
  assert.deepEqual(normalizeServerOrigin('https://evil.example\\@good.example'), notUrl);
  assert.deepEqual(normalizeServerOrigin('http://127.0.0.1:8787/../'), ok('http://127.0.0.1:8787'));
  assert.deepEqual(normalizeServerOrigin(' https://x.example/path?q#f'), ok('https://x.example'));
  // Other ports, and no port (80), are not in the CSP.
  assert.deepEqual(normalizeServerOrigin('http://localhost:3000'), notHttps);
  assert.deepEqual(normalizeServerOrigin('http://localhost'), notHttps);
  assert.deepEqual(normalizeServerOrigin('http://127.0.0.1:9'), notHttps);
  // https is not limited to a port.
  assert.deepEqual(normalizeServerOrigin('https://localhost.evil.com:8443'), ok('https://localhost.evil.com:8443'));
  assert.deepEqual(normalizeServerOrigin('https://x.example/a b'), notUrl);
});

test('urls: a server link is accepted only on the configured server origin (https, or the local http form)', () => {
  const origin = 'https://shuttle.acme.workers.dev';
  const good = `${origin}/v/abc`;
  assert.equal(serverLinkOrNull(good, origin), good);
  assert.equal(serverLinkOrNull(good, `${origin}/ignored/path`), good);
  assert.equal(serverLinkOrNull('http://localhost:8787/v/abc', 'http://localhost:8787'), 'http://localhost:8787/v/abc');
  for (const bad of [
    'javascript:alert(1)',
    'data:text/html,<script>1</script>',
    'chrome://extensions',
    'file:///C:/a.html',
    'https://phish.example/v/abc',
    'https://shuttle.acme.workers.dev.evil.com/v/abc',
    'https://user:pw@shuttle.acme.workers.dev/v/abc',
    'https://shuttle.acme.workers.dev\\@evil.example/v/abc',
    'http://shuttle.acme.workers.dev/v/abc',
    'https://shuttle.acme.workers.dev:8443/v/abc',
    '/v/abc',
    '',
  ]) {
    assert.equal(serverLinkOrNull(bad, origin), null, bad);
  }
  assert.equal(serverLinkOrNull('http://localhost:8787/v/abc', origin), null);
  assert.equal(serverLinkOrNull(`${origin}/v/${'a'.repeat(2048)}`, origin), null);
  assert.equal(serverLinkOrNull(`${origin}/v/${'a'.repeat(2048 - origin.length - 3)}`, origin)?.length, 2048);
  assert.equal(serverLinkOrNull(good, ''), null);
  assert.equal(serverLinkOrNull(good, null), null);
  assert.equal(serverLinkOrNull(good, 'http://example.com'), null);
  assert.equal(serverLinkOrNull(42, origin), null);
});

test('urls: hostOf', () => {
  assert.equal(hostOf('https://dash.cloudflare.com/login'), 'dash.cloudflare.com');
  assert.equal(hostOf('http://localhost:8787/x'), 'localhost:8787');
  assert.equal(hostOf('nope'), '');
  assert.equal(hostOf(null), '');
});

test('names: safeFileName replaces Windows-illegal characters (S-07 AC3)', () => {
  assert.equal(safeFileName('a<b>:c?'), 'a-b--c-');
  assert.equal(safeFileName('Create an R2 bucket'), 'Create an R2 bucket');
  assert.equal(safeFileName('a/b\\c|d*e"f'), 'a-b-c-d-e-f');
  assert.equal(safeFileName('name...'), 'name---');
  assert.equal(safeFileName('line\nbreak\u0000'), 'line-break-');
  assert.equal(safeFileName('x'.repeat(300)).length, 100);
  assert.equal(safeFileName(''), 'Shuttle video');
  assert.equal(safeFileName('   '), 'Shuttle video');
  assert.equal(safeFileName('CON'), 'CON-');
  assert.equal(safeFileName('com1.txt'), 'com1.txt-');
});

test('2c names: autoTitle is the recorded tab\'s title, else plain words; a date only to tell two apart', () => {
  assert.equal(autoTitle({ source: 'tab', kind: 'video', pageTitle: ' Create a bucket | Cloudflare ', host: 'x', dateText: 'Dec 13' }), 'Create a bucket | Cloudflare');
  assert.equal(autoTitle({ source: 'tab', kind: 'video', pageTitle: '(3) Inbox \u00b7 Acme Mail', dateText: 'Dec 13' }), 'Inbox \u00b7 Acme Mail');
  assert.equal(autoTitle({ source: 'tab', kind: 'video', pageTitle: '', host: 'x', dateText: 'Dec 13' }), 'Tab recording');
  assert.equal(autoTitle({ source: 'screen', kind: 'video', pageTitle: 'ignored', dateText: 'Dec 13' }), 'Screen recording');
  assert.equal(autoTitle({ source: 'camera', kind: 'video', dateText: 'Dec 13' }), 'Camera recording');
  assert.equal(autoTitle({ source: null, kind: 'steps', pageTitle: 'Billing \u00b7 Acme Admin', dateText: 'Dec 13' }), 'Billing \u00b7 Acme Admin');
  assert.equal(autoTitle({ source: null, kind: 'steps', host: 'dash.cloudflare.com', dateText: 'Dec 13' }), 'Steps on dash.cloudflare.com');
  assert.equal(autoTitle({ source: null, kind: 'steps', dateText: 'Dec 13' }), 'Steps');
  assert.ok(!/Dec|AM|PM|20\d\d/.test(autoTitle({ source: 'screen', kind: 'video', dateText: 'Dec 13', timeText: '12:46 AM' })));
  // Taken: the short date, then the time, then a number.
  const existing = ['Screen recording', 'Sign in \u00b7 Acme Admin'];
  assert.equal(autoTitle({ source: 'screen', kind: 'video', dateText: 'Dec 13', timeText: '12:46 AM', existing }), 'Screen recording (Dec 13)');
  assert.equal(autoTitle({ source: 'tab', kind: 'video', pageTitle: 'Sign in \u00b7 Acme Admin', dateText: 'Dec 13', timeText: '12:46 AM', existing }), 'Sign in \u00b7 Acme Admin (Dec 13)');
  existing.push('screen recording (dec 13)');
  assert.equal(autoTitle({ source: 'screen', kind: 'video', dateText: 'Dec 13', timeText: '12:46 AM', existing }), 'Screen recording (Dec 13, 12:46 AM)');
  existing.push('Screen recording (Dec 13, 12:46 AM)');
  assert.equal(autoTitle({ source: 'screen', kind: 'video', dateText: 'Dec 13', timeText: '12:46 AM', existing }), 'Screen recording (Dec 13, 12:46 AM) 2');
  assert.equal(autoTitle({ source: 'tab', kind: 'video', pageTitle: 'x'.repeat(500), dateText: 'd' }).length, 120);
  assert.ok(autoTitle({ source: 'tab', kind: 'video', pageTitle: 'x'.repeat(500), dateText: 'Dec 13', existing: [`${'x'.repeat(119)}\u2026`] }).length <= 120);
});

test('names: an automatic title never carries what the "hide" settings hide; a typed one is left alone', () => {
  const tab = /** @type {const} */ ({ source: 'tab', kind: 'video', dateText: 'Dec 13' });
  const redaction = { hideEmails: true, words: ['falcon'] };
  assert.equal(autoTitle({ ...tab, pageTitle: 'Inbox (3) - jane@example.com', redaction }), 'Inbox (3) - [hidden]');
  assert.equal(autoTitle({ ...tab, pageTitle: 'Inbox (3) - jane@example.com', redaction: { hideEmails: false, words: [] } }), 'Inbox (3) - jane@example.com');
  // Private as a whole (the user's word is in it): the plain name.
  assert.equal(autoTitle({ ...tab, pageTitle: 'Falcon launch plan', redaction }), 'Tab recording');
  assert.equal(autoTitle({ ...tab, source: null, kind: 'steps', pageTitle: 'jane@example.com', redaction }), 'Steps');
  // The cut at 120 characters does not leave half an address.
  assert.ok(!autoTitle({ ...tab, pageTitle: `${'x '.repeat(55)}jane.longer@example.com`, redaction }).includes('jane'));

  const rec = /** @type {const} */ ({ source: 'tab', kind: 'video', title: 'Inbox - jane@example.com', titleEdited: false });
  assert.equal(titleToSend(rec, redaction), 'Inbox - [hidden]');
  assert.equal(titleToSend({ ...rec, title: 'Inbox - [hidden]' }, redaction), 'Inbox - [hidden]');
  assert.equal(titleToSend({ ...rec, title: 'Falcon plan (Dec 13)' }, redaction), 'Tab recording');
  assert.equal(titleToSend({ ...rec, title: 'Mail \u2014 jane.doe@exam\u2026' }, redaction), 'Mail \u2014 [hidden]');
  assert.equal(titleToSend({ ...rec, title: 'Mail \u2014 jane.doe@exam\u2026 (Dec 13)' }, redaction), 'Mail \u2014 [hidden] (Dec 13)');
  assert.equal(titleToSend({ ...rec, titleEdited: true }, redaction), 'Inbox - jane@example.com');
});

test('text: strips control and direction characters, keeps newlines, cuts with an ellipsis', () => {
  assert.equal(stripControl('a\u0000b\u202ec\u200bd\u2066e\u0085f\ng'), 'abcdef\ng');
  assert.equal(cleanLine('  hello \n\t world\u202e  '), 'hello world');
  assert.equal(cleanLine(42), '');
  assert.equal(truncate('abcdef', 4), 'abc\u2026');
  assert.equal(truncate('abcdef', 6), 'abcdef');
  assert.equal(truncate('abc', 1), 'a');
  assert.equal(cleanLine('x'.repeat(50), 10).length, 10);
});

test('layout: bubble rect by corner and size, diameter 14/20/28% of the height (contracts 4.1)', () => {
  assert.deepEqual(bubbleRect(1920, 1080, { corner: 'bottom-left', size: 'M' }), { x: 32, y: 1080 - 32 - 216, d: 216 });
  assert.deepEqual(bubbleRect(1920, 1080, { corner: 'top-right', size: 'S' }), { x: 1920 - 32 - 151, y: 32, d: 151 });
  assert.deepEqual(bubbleRect(1280, 720, { corner: 'top-left', size: 'L' }), { x: 22, y: 22, d: 202 });
  assert.deepEqual(bubbleRect(1280, 720, { corner: 'bottom-right', size: 'L' }), { x: 1280 - 22 - 202, y: 720 - 22 - 202, d: 202 });
});

test('layout: tab-mode bubble stays inside the viewport (screens 5)', () => {
  assert.deepEqual(clampBubble({ x: -10, y: 5000 }, { width: 1000, height: 700 }, 'M'), { x: 0, y: 700 - TAB_BUBBLE_DIAMETER.M });
  assert.deepEqual(clampBubble({ x: 5000, y: 20.4 }, { width: 1000, height: 700 }, 'S'), { x: 880, y: 20 });
  assert.deepEqual(clampBubble({ x: 50, y: 50 }, { width: 100, height: 100 }, 'L'), { x: 0, y: 0 });
});

test('waveform: one line per column, centred, loudest peak wins', () => {
  assert.equal(peaksToPath(new Float32Array(), 100, 40), 'M0 20H100');
  assert.equal(peaksToPath(Float32Array.of(0.5, 1), 2, 40), 'M0.5 10V30M1.5 0V40');
  assert.equal(peaksToPath(Float32Array.of(0.1, 0.9, 0.2, 0.3), 2, 20), 'M0.5 1V19M1.5 7V13');
  assert.equal(peaksToPath(Float32Array.of(0, 0), 2, 20), 'M0.5 9.5V10.5M1.5 9.5V10.5');
  assert.equal(peaksToPath(Float32Array.of(1), 0, 20), 'M0 10H0');
});
