// @ts-check
/**
 * Cases from the security reviews (design/sec/ext-redact-poc.mjs and design/sec-ext/poc-steps.mjs):
 * each one leaked before the fix.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cleanUrl, isPrivateField, recheckStepEvent, redactText, redactTyped, urlPattern, MAX_TYPED } from '../../../src/lib/redact.js';
import { candidateLeaks, rankSelectors } from '../../../src/lib/selectors.js';
import { writeInstruction } from '../../../src/lib/instructions.js';

test('review 4: cleanUrl leaves out pwd, pass, ticket, email and sid parameters, secret values under any key, and nested tokens', () => {
  assert.equal(cleanUrl('https://app.example/login?pwd=hunter2'), 'https://app.example/login');
  assert.equal(cleanUrl('https://app.example/login?pass=hunter2&user=bob'), 'https://app.example/login?user=bob');
  assert.equal(cleanUrl('https://sso.example/cas?ticket=ST-12345-abcdef'), 'https://sso.example/cas');
  assert.equal(cleanUrl('https://app.example/x?email=bob%40corp.com'), 'https://app.example/x');
  assert.equal(cleanUrl('https://app.example/x?sid=8f14e45fceea167a5a36dedd4bea2543'), 'https://app.example/x');
  assert.equal(cleanUrl('https://app.example/search?q=sk_live_51Habcdefghijklmnop'), 'https://app.example/search');
  assert.equal(cleanUrl('https://app.example/search?q=bob%40corp.com&page=2'), 'https://app.example/search?page=2');
  assert.equal(cleanUrl('https://app.example/go?next=%2Fcb%3Faccess_token%3DSECRET123'), 'https://app.example/go');
  assert.equal(cleanUrl('https://app.example/go?next=%252Fcb%253Fcode%253Dabc'), 'https://app.example/go', 'double-encoded');
  assert.equal(cleanUrl('https://app.example/search?q=team+videos&page=2'), 'https://app.example/search?q=team+videos&page=2');
});

test('review 4: cleanUrl drops fragments with key=value pairs or secrets, and keeps anchors and hash routes', () => {
  assert.equal(cleanUrl('https://app.example/#/settings/profile'), 'https://app.example/#/settings/profile');
  assert.equal(cleanUrl('https://app.example/#!/inbox/42'), 'https://app.example/#!/inbox/42');
  assert.equal(cleanUrl('https://app.example/#/reset/Qm9iU2VjcmV0UmVzZXRUb2tlbg'), 'https://app.example/#/reset/[hidden]');
  assert.equal(cleanUrl('https://app.example/#/callback?code=abc123&state=x'), 'https://app.example/#/callback');
  assert.equal(cleanUrl('https://app.example/#/cb/access_token=abc'), 'https://app.example/');
  assert.equal(cleanUrl('https://app.example/#eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig'), 'https://app.example/');
  assert.equal(cleanUrl('https://app.example/cb#refresh_token=rt.abc&token_type=bearer'), 'https://app.example/cb');
  assert.equal(cleanUrl('https://app.example/cb#code=4%2F0AbcDEF&state=xyz'), 'https://app.example/cb');
  assert.equal(cleanUrl('https://send.example/download/abc#kj3LZ9dQ8xY_secretkey_material'), 'https://send.example/download/abc');
  assert.equal(cleanUrl('https://docs.example/guide#section-2'), 'https://docs.example/guide#section-2');
});

test('review 4: cleanUrl hides token-like path segments; ids stay (and become * in the pattern)', () => {
  assert.equal(cleanUrl('https://app.example/reset-password/Qm9iU2VjcmV0UmVzZXRUb2tlbg'), 'https://app.example/reset-password/[hidden]');
  assert.equal(cleanUrl('https://app.example/magic/eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig'), 'https://app.example/magic/[hidden]');
  assert.equal(cleanUrl('https://app.example/invite/a1b2c3d4e5'), 'https://app.example/invite/[hidden]');
  assert.equal(cleanUrl('https://app.example/u/bob%40corp.com/settings'), 'https://app.example/u/[hidden]/settings');
  assert.equal(urlPattern(cleanUrl('https://app.example/reset/8f14e45fceea167a5a36dedd4bea2543')), 'https://app.example/reset/*');
  assert.equal(cleanUrl('https://dash.cloudflare.com/5f2c0a9d8e7b6a5f4c3d2e1f0a9b8c7d/home'), 'https://dash.cloudflare.com/5f2c0a9d8e7b6a5f4c3d2e1f0a9b8c7d/home');
  assert.equal(cleanUrl('https://github.com/org/repo/pull/123/files'), 'https://github.com/org/repo/pull/123/files');
  assert.equal(cleanUrl('https://app.example/download/v2.3.1'), 'https://app.example/download/v2.3.1');
});

test('review 4 / second review A: card, CVC, expiry, pw, PIN, code, account and recovery field names are private', () => {
  /** @param {Record<string, string>} o */
  const f = (o) => ({ tag: 'input', type: 'text', ...o });
  for (const name of ['card_number', 'cardNo', 'ccnum', 'cc-number', 'cc-exp', 'expiry', 'exp_date']) assert.equal(isPrivateField(f({ name })), 'card', name);
  for (const name of ['security_code', 'cvc', 'CVV2', 'csc', 'pw', 'passwd', 'client-secret', 'account_number', 'ssn', 'sin', 'tax_id', 'routingNumber']) {
    assert.equal(isPrivateField(f({ name })), 'private-field', name);
  }
  for (const name of ['pin_code', 'verification_code', 'otpCode', '2FA']) assert.equal(isPrivateField(f({ name })), 'code', name);
  assert.equal(isPrivateField(f({ label: 'Recovery phrase' })), 'private-field');
  assert.equal(isPrivateField(f({ label: 'Seed words' })), 'private-field');
  for (const name of ['spinner', 'company', 'bucket-name', 'expand', 'pinned']) assert.equal(isPrivateField(f({ name })), null, name);
});

test('review 2: secrets inside multi-word typed values are hidden and the rest kept', () => {
  assert.equal(redactText('Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl').text, 'Bearer [hidden]');
  assert.equal(redactText('Authorization: Bearer abcdef123456').text, 'Authorization: Bearer [hidden]');
  assert.equal(redactTyped('API_KEY=sk_live_51Habcdefghijklmnop').value, null);
  assert.equal(redactText('set API_KEY=sk_live_51Habcdefghijklmnop now').text, 'set API_KEY=[hidden] now');
  assert.equal(redactText('password: hunter2 ok').text, 'password: [hidden] ok');
  assert.equal(redactText('bob@corp.com, alice@corp.com').text, '[hidden], [hidden]');
  assert.equal(redactText('bob@corp.com, alice@corp.com', { hideEmails: false }).text, 'bob@corp.com, alice@corp.com');
  assert.equal(
    redactText('abandon ability able about above absent absorb abstract absurd abuse access accident').text,
    '[hidden]',
  );
  assert.equal(redactText('my words: abandon ability able about above absent absorb abstract absurd abuse access accident').text, 'my words: [hidden]');
  assert.equal(redactText('card 4111 1111 1111 1111 exp 12/27 cvc 123').text, 'card [hidden] exp 12/27 cvc [hidden]');
  assert.equal(redactText('card 4111-1111-1111-1111').text, 'card [hidden]');
  assert.equal(redactText('my token is sk-abc123').text, 'my token is [hidden]');
  assert.equal(redactTyped('123-45-6789').kind, 'secret');
  assert.equal(redactTyped('4111.1111.1111.1111').kind, 'card');
});

test('review 2: ordinary text stays, long text is cut to 80 characters after hiding', () => {
  for (const v of ['Ship it on Monday', 'Create an R2 storage bucket for the team please and thank you all very much ok', 'Order 12345 shipped', 'team-videos']) {
    assert.equal(redactText(v).text, v, v);
  }
  const long = `Notes for the team: ${'please review the bucket settings and '.repeat(5)}thanks`;
  const r = redactTyped(long);
  assert.equal(r.kind, null);
  assert.equal(r.value?.length, MAX_TYPED);
  assert.ok(r.value?.endsWith('…'));
  assert.equal(redactTyped(`${'x '.repeat(10)}sk_live_51Habcdefghijklmnop ${'y '.repeat(50)}`).value?.includes('sk_live'), false);
});

test('second review A: a 3-digit CVC and an alphanumeric code in a code field are codes', () => {
  assert.equal(redactTyped('123', { fieldName: 'security_code' }).kind, 'code');
  assert.equal(redactTyped('A1B2C3', { fieldName: 'verification_code' }).kind, 'code');
  assert.equal(redactTyped('123', { fieldName: 'Quantity' }).value, '123');
});

test('review 3: text, role, label, id and [value=…] selectors that contain a secret are dropped, not cut', () => {
  const kept = rankSelectors([
    { kind: 'text', value: 'Signed in as bob@corp.com', exact: true, matches: 1 },
    { kind: 'text', value: 'Key: sk_live_51Habcdefghijklmnop', exact: true, matches: 1 },
    { kind: 'role', role: 'button', name: 'Copy ghp_abcdefghijklmnopqrstuvwxyz0123456789', matches: 1 },
    { kind: 'label', value: 'Token for bob@corp.com', matches: 1 },
    { kind: 'css', css: 'input[value="sk_live_51Habcdefghijklmnop"]', matches: 1 },
    { kind: 'css', css: "a[title='mail bob@corp.com']", matches: 1 },
    { kind: 'role', role: 'button', name: 'Save', matches: 1 },
    { kind: 'xpath', xpath: '/html/body', matches: 1 },
  ]);
  assert.deepEqual(kept.map((s) => s.kind), ['role', 'xpath']);
  assert.equal(kept[0]?.name, 'Save');
  assert.equal(candidateLeaks({ kind: 'text', value: 'Signed in as bob@corp.com' }), true);
  assert.equal(candidateLeaks({ kind: 'text', value: 'Create bucket' }), false);
});

/** @param {string} value @param {Record<string, unknown>} [target] @returns {import('../../../src/shared/types.js').StepEvent} */
function typeEvent(value, target = {}) {
  return /** @type {any} */ ({
    action: 'type',
    atMs: 1,
    page: { url: 'https://app.example/x?pwd=hunter2#code=abc', title: 'Hi bob@corp.com' },
    frame: [{ url: 'https://pay.example/f?token=abc', selectors: [] }],
    target: { role: 'textbox', name: 'Note', tag: 'input', text: null, label: 'Note', placeholder: null, inputType: 'text', bbox: { x: 0, y: 0, width: 1, height: 1 }, inShadowDom: false, candidates: [], ...target },
    value,
    key: null,
    redactedKind: null,
    privateRects: [],
    viewport: { width: 100, height: 100, devicePixelRatio: 1 },
  });
}

test('review 2: the recorder re-checks every step (defence in depth) and the instruction uses the hidden value', () => {
  const o = { hideEmails: true, words: ['falcon'] };
  const a = recheckStepEvent(typeEvent('API_KEY=sk_live_51Habcdefghijklmnop and Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl'), o);
  assert.equal(JSON.stringify(a).includes('sk_live'), false);
  assert.equal(JSON.stringify(a).includes('eyJ'), false);
  assert.equal(a.page.url, 'https://app.example/x');
  assert.equal(a.page.title, 'Hi [hidden]');
  assert.equal(a.frame?.[0]?.url, 'https://pay.example/f');
  // A field the page script could not judge (a frame without the user's words).
  const b = recheckStepEvent(typeEvent('Q3 plans', { name: 'Falcon notes', label: 'Falcon notes' }), o);
  assert.equal(b.value, null);
  assert.equal(b.redactedKind, 'custom');
  const c = recheckStepEvent(typeEvent('Hunter2!', { name: 'pw', label: 'pw' }), o);
  assert.equal(c.value, null);
  assert.equal(c.redactedKind, 'private-field');
  const step = { action: 'type', value: 'token Bearer abcdef123456 here', target: { name: 'Note', role: 'textbox' } };
  assert.equal(writeInstruction(step, { width: 100, height: 100 }).includes('abcdef123456'), false);
});

test('false positives: postal, phone and promotion codes are not secret; one-time, verification, security and PIN codes are', () => {
  for (const fieldName of ['Zip code', 'zip', 'postal_code', 'Postcode', 'postal-code', 'Country code', 'areaCode', 'Promo code', 'Coupon code']) {
    assert.equal(redactTyped('94107', { fieldName }).value, '94107', fieldName);
    assert.equal(isPrivateField({ tag: 'input', type: 'text', name: fieldName }), null, fieldName);
  }
  assert.equal(isPrivateField({ tag: 'input', type: 'text', autocomplete: 'postal-code', name: 'zip' }), null);
  for (const fieldName of ['One-time code', 'Verification code', 'security_code', 'PIN', 'sms code', 'otp']) {
    assert.equal(redactTyped('493817', { fieldName }).kind, 'code', fieldName);
  }
});
