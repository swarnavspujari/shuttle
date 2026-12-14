// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { classifyValue, cleanUrl, hiddenNoun, isGeneratedToken, isLuhn, isPrivateField, urlPattern } from '../../../src/lib/redact.js';

test('S-12 AC1 / pattern-format 3.1: type=password is private (kind password)', () => {
  assert.equal(isPrivateField({ tag: 'input', type: 'password' }), 'password');
  assert.equal(isPrivateField({ tag: 'input', type: 'PASSWORD' }), 'password');
});

test('S-12 AC1 / 3.1: autocomplete hints (cc-* is card, one-time-code is code, passwords are password)', () => {
  for (const a of ['cc-number', 'cc-csc', 'cc-exp', 'cc-exp-month', 'cc-exp-year', 'billing cc-number']) {
    assert.equal(isPrivateField({ autocomplete: a }), 'card', a);
  }
  assert.equal(isPrivateField({ autocomplete: 'one-time-code' }), 'code');
  assert.equal(isPrivateField({ autocomplete: 'current-password' }), 'password');
  assert.equal(isPrivateField({ autocomplete: 'new-password' }), 'password');
  assert.equal(isPrivateField({ autocomplete: 'email' }), null);
});

test('S-12 AC1 / 3.1: name, id, label, placeholder or aria-label matching the private words', () => {
  const words = ['Password', 'passcode', 'pwd', 'Secret key', 'API token', 'api key', 'api_key', 'OTP', '2FA', 'mfa code', 'CVV', 'cvc', 'SSN', 'Social security number', 'IBAN', 'routing number', 'PIN', 'Card number', 'Security code', 'passphrase'];
  for (const w of words) {
    for (const field of ['name', 'id', 'label', 'placeholder', 'ariaLabel']) {
      assert.notEqual(isPrivateField({ [field]: w }), null, `${field}: ${w}`);
    }
  }
  assert.equal(isPrivateField({ name: 'bucket-name', label: 'Bucket name', placeholder: 'my-bucket' }), null);
  assert.equal(isPrivateField({ name: 'pinned' }), null, 'pin must be a whole word');
  assert.equal(isPrivateField({}), null);
});

test('3.1 kinds: OTP and pin are code, card number is card, the rest private-field', () => {
  assert.equal(isPrivateField({ name: 'otp' }), 'code');
  assert.equal(isPrivateField({ label: 'Enter your PIN' }), 'code');
  assert.equal(isPrivateField({ label: 'Card number' }), 'card');
  assert.equal(isPrivateField({ label: 'CVV' }), 'private-field');
  assert.equal(isPrivateField({ label: 'Password' }), 'private-field');
});

test('S-12 AC1 / 3.1: marker attributes and classes', () => {
  for (const a of ['data-private', 'data-sensitive', 'data-shuttle-hide']) assert.equal(isPrivateField({ attributes: ['id', a] }), 'private-field', a);
  for (const c of ['rr-mask', 'rr-block', 'fs-exclude', 'fs-mask', 'ph-no-capture', 'sentry-mask']) assert.equal(isPrivateField({ classes: ['x', c] }), 'private-field', c);
  assert.equal(isPrivateField({ attributes: ['data-testid'], classes: ['btn'] }), null);
});

test('3.1: the user\'s extra words match label and name, case-insensitive (kind custom)', () => {
  assert.equal(isPrivateField({ label: 'Account Number' }, ['account number']), 'custom');
  assert.equal(isPrivateField({ name: 'acct_ID' }, ['ACCT']), 'custom');
  assert.equal(isPrivateField({ label: 'Delivery notes' }, ['  ', '']), null);
  assert.equal(isPrivateField({ label: 'Account Number' }), 'private-field', 'account numbers are private since the security review');
  assert.equal(isPrivateField({ type: 'password', label: 'Account' }, ['account']), 'password');
});

test('isLuhn', () => {
  assert.equal(isLuhn('4242424242424242'), true);
  assert.equal(isLuhn('4242424242424241'), false);
  assert.equal(isLuhn('4242 4242'), false);
  assert.equal(isLuhn(''), false);
});

test('S-12 AC2 / 3.2: Luhn-valid numbers of 13 to 19 digits are card', () => {
  assert.equal(classifyValue('4242 4242 4242 4242'), 'card');
  assert.equal(classifyValue('4242-4242-4242-4242'), 'card');
  assert.equal(classifyValue('4242424242424241'), null);
  assert.equal(classifyValue('4222222222222'), 'card'); // 13 digits
  assert.equal(classifyValue('1234567'), null);
});

test('S-12 AC2 / 3.2: JWTs and key prefixes are secret', () => {
  assert.equal(classifyValue('eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abc-_def'), 'secret');
  for (const p of ['sk-live-abc', 'sk_live_abc', 'sk_test_abc', 'rk_live_x', 'pk_live_x', 'AKIAIOSFODNN7EXAMPLE', 'ASIAXXXXXXXX', 'ghp_abc', 'gho_abc', 'github_pat_abc', 'xoxb-123', 'xoxp-123', 'AIzaSyAbc', 'glpat-abc', 'shk_abc']) {
    assert.equal(classifyValue(p), 'secret', p);
  }
  assert.equal(classifyValue('skate park'), null);
  assert.equal(classifyValue('xoxo'), null);
});

test('S-12 AC2 / 3.2: 32+ character tokens are secret, plain words and sentences are not', () => {
  assert.equal(classifyValue('0123456789abcdef0123456789abcdef'), 'secret');
  assert.equal(classifyValue('abcdef0123456789abcdef0123456789abcdef'), 'secret');
  assert.equal(classifyValue('Zm9vYmFyMTIzNDU2Nzg5MGFiY2RlZmdoaWprbG1ub3A'), 'secret');
  assert.equal(classifyValue('g'.repeat(40)), null, 'letters only');
  assert.equal(classifyValue('this-is-a-very-long-but-ordinary-bucket-name'), null);
  assert.equal(classifyValue('Create an R2 storage bucket for the team'), null);
  assert.equal(classifyValue('team-videos'), null);
});

test('S-12 AC2 / 3.2: emails are hidden only when hideEmails is on', () => {
  assert.equal(classifyValue('a@b.co'), 'email');
  assert.equal(classifyValue('a@b.co', { hideEmails: false }), null);
  assert.equal(classifyValue('not an email@x'), null);
});

test('S-12 AC2 / 3.2: a value that contains a user word is custom', () => {
  assert.equal(classifyValue('Project Falcon launch', { words: ['falcon'] }), 'custom');
  assert.equal(classifyValue('Project Eagle', { words: ['falcon', ' '] }), null);
});

test('3.2: 4 to 8 digits in a code-like field are code', () => {
  assert.equal(classifyValue('123456', { fieldName: 'Verification code' }), 'code');
  assert.equal(classifyValue('1234', { fieldName: 'PIN' }), 'code');
  assert.equal(classifyValue('123456', { fieldName: 'Quantity' }), null);
  assert.equal(classifyValue('123456789', { fieldName: 'code' }), null);
  assert.equal(classifyValue('', { fieldName: 'code' }), null);
  assert.equal(classifyValue(null), null);
});

test('3.3: cleanUrl drops user:password@, parameters with secret values, and token fragments', () => {
  assert.equal(cleanUrl('https://user:pw@example.com/path'), 'https://example.com/path');
  assert.equal(cleanUrl('https://a.test/x?id=5&token=abc123&Api_Key=zzz&q=hello'), 'https://a.test/x?id=5&q=hello');
  assert.equal(cleanUrl('https://a.test/cb?code=1&state=2&session_id=3&sig=4&jwt=5&access=6&refresh=7&otp=8&password=9&auth=10&secret=11'), 'https://a.test/cb?state=2');
  assert.equal(cleanUrl('https://a.test/#access_token=abc&x=1'), 'https://a.test/');
  assert.equal(cleanUrl('https://a.test/#id_token=abc'), 'https://a.test/');
  assert.equal(cleanUrl('https://a.test/page#section-2'), 'https://a.test/page#section-2');
  assert.equal(cleanUrl('https://a.test/x?token=&flag&k%65y=v'), 'https://a.test/x?token=&flag');
  assert.equal(cleanUrl('not a url'), '');
  assert.equal(cleanUrl('https://dash.cloudflare.com/login'), 'https://dash.cloudflare.com/login');
  assert.equal(cleanUrl('about:blank'), 'about:blank');
  assert.equal(cleanUrl(`https://a.test/${'x'.repeat(3000)}`).length, 2048);
  assert.equal(cleanUrl(cleanUrl('https://a.test/?token=zzz')), 'https://a.test/');
  // An address cleaned by an older version: its hidden parameters are left out too.
  assert.equal(cleanUrl('https://a.test/d?email=[hidden]&pw=%5Bhidden%5D&tab=2'), 'https://a.test/d?tab=2');
  assert.equal(cleanUrl('https://a.test/d?email=[hidden]'), 'https://a.test/d');
});

test('1.5: urlPattern replaces id-like path segments and query values with *, and leaves out hidden parameters', () => {
  assert.equal(urlPattern('https://dash.cloudflare.com/5f2c0a9d8e7b6a5f4c3d2e1f0a9b8c7d/home'), 'https://dash.cloudflare.com/*/home');
  assert.equal(urlPattern('https://dash.cloudflare.com/5f2c0a9d8e7b6a5f4c3d2e1f0a9b8c7d/r2/default/buckets/team-videos'), 'https://dash.cloudflare.com/*/r2/default/buckets/team-videos');
  assert.equal(urlPattern('https://a.test/orders/1234567/items/550e8400-e29b-41d4-a716-446655440000'), 'https://a.test/orders/*/items/*');
  assert.equal(urlPattern('https://a.test/p?x=1&y=two&flag#frag'), 'https://a.test/p?x=1&y=two&flag');
  assert.equal(urlPattern('https://a.test/p?order=1234567&tab=billing'), 'https://a.test/p?order=*&tab=billing');
  assert.equal(urlPattern('https://a.test/dashboard.html?email=[hidden]&pw=[hidden]'), 'https://a.test/dashboard.html');
  assert.equal(urlPattern('https://a.test/dashboard.html?email=dana%40acme.test&pw=hunter2'), 'https://a.test/dashboard.html', 'cleaned first');
  assert.equal(urlPattern('https://a.test/abcdef0123456789abcd'), 'https://a.test/*');
  assert.equal(urlPattern('https://u:p@a.test/login#x'), 'https://a.test/login');
  assert.equal(urlPattern('nope'), '');
});

test('1.4 rule 2: isGeneratedToken', () => {
  for (const t of ['r-8f3a9c2e1b', ':r1:', ':R2a:', 'radix-:r5:', 'Radix-xyz', 'ember123', 'ember1', '550e8400-e29b-41d4-a716-446655440000', 'item-12345', 'a1b2c3d4e5', 'id9999']) {
    assert.equal(isGeneratedToken(t), true, t);
  }
  for (const t of ['', 'bucket-name', 'login-input-email', 'sidebar-nav-r2', 'r2-create-bucket', 'step-01', 'h1', 'main', 'abc123']) {
    assert.equal(isGeneratedToken(t), false, t);
  }
});

test('hiddenNoun (pattern-format 2)', () => {
  assert.deepEqual(
    ['password', 'card', 'code', 'secret', 'email', 'custom', 'private-field', null].map((k) => hiddenNoun(/** @type {any} */ (k))),
    ['password', 'card number', 'code', 'secret value', 'email address', 'private value', 'private value', 'private value'],
  );
});
