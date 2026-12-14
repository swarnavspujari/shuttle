// @ts-check
import assert from 'node:assert/strict';
import { pbkdf2Sync } from 'node:crypto';
import { test } from 'node:test';
import { deriveLinkKey, formatPassword, generatePassword, isValidPassword, normalizePassword } from '../../../src/lib/password.js';
import { PASSWORD_ALPHABET, PASSWORD_ITERATIONS } from '../../../src/shared/constants.js';

test('contracts 13.2: normalizePassword is NFC, no spaces or dashes, lower case', () => {
  assert.equal(normalizePassword(' K7M2-X9QP 4TFA\t'), 'k7m2x9qp4tfa');
  assert.equal(normalizePassword('Cafe\u0301'), normalizePassword('Caf\u00e9'));
  assert.equal(normalizePassword('Caf\u00e9'), 'caf\u00e9');
});

test('contracts 13.2: a password has 8 to 128 characters after normalizing', () => {
  assert.equal(isValidPassword('abcd-efg'), false);
  assert.equal(isValidPassword('abcd-efgh'), true);
  assert.equal(isValidPassword('x'.repeat(128)), true);
  assert.equal(isValidPassword('x'.repeat(129)), false);
});

test('contracts 13.2: formatPassword groups of four', () => {
  assert.equal(formatPassword('k7m2x9qp4tfa'), 'k7m2-x9qp-4tfa');
  assert.equal(formatPassword('K7M2-X9QP-4TFA'), 'k7m2-x9qp-4tfa');
});

test('T-25: generatePassword makes 12 characters of the alphabet and skips biased bytes', () => {
  const seen = new Uint8Array(1);
  const p = generatePassword((n) => {
    seen[0] = 0;
    return Uint8Array.from({ length: n }, (_, i) => i); // 0..23: all below 248
  });
  assert.equal(p.length, 12);
  assert.ok([...p].every((c) => PASSWORD_ALPHABET.includes(c)));
  // 255, 254 ... are rejected; only 5, 6, 7... are used.
  let calls = 0;
  const q = generatePassword((n) => {
    calls++;
    return calls === 1 ? new Uint8Array(n).fill(250) : Uint8Array.from({ length: n }, () => 3);
  });
  assert.equal(q, PASSWORD_ALPHABET[3]?.repeat(12));
  assert.equal(calls, 2);
  assert.throws(() => generatePassword(() => new Uint8Array(0)), RangeError);
});

test('T-25: generatePassword is uniform over the alphabet (chi-square, 60 000 characters)', () => {
  const counts = new Map([...PASSWORD_ALPHABET].map((c) => [c, 0]));
  let total = 0;
  while (total < 60_000) {
    for (const c of generatePassword((n) => globalThis.crypto.getRandomValues(new Uint8Array(n)))) {
      counts.set(c, (counts.get(c) ?? 0) + 1);
      total++;
    }
  }
  const expected = total / PASSWORD_ALPHABET.length;
  let chi = 0;
  for (const n of counts.values()) chi += (n - expected) ** 2 / expected;
  // 30 degrees of freedom: the 99.99th percentile is about 62.
  assert.ok(chi < 62, `chi-square ${chi}`);
});

test('contracts 13.2: deriveLinkKey equals Node pbkdf2Sync for three vectors', async () => {
  const vectors = [
    { password: 'k7m2x9qp4tfa', salt: Uint8Array.from({ length: 16 }, (_, i) => i), iterations: PASSWORD_ITERATIONS },
    { password: 'K7M2-X9QP-4TFA', salt: new Uint8Array(16).fill(255), iterations: 1000 },
    { password: 'Pass\u0301 w\u00f6rd 99!', salt: Uint8Array.from({ length: 16 }, (_, i) => 200 - i * 7), iterations: 12_345 },
  ];
  for (const v of vectors) {
    const link = await deriveLinkKey(v.password, v.salt, v.iterations, globalThis.crypto.subtle);
    const expected = pbkdf2Sync(Buffer.from(normalizePassword(v.password), 'utf8'), Buffer.from(v.salt), v.iterations, 32, 'sha256');
    assert.equal(link.key, expected.toString('base64url'));
    assert.equal(link.salt, Buffer.from(v.salt).toString('base64url'));
    assert.equal(link.iterations, v.iterations);
    assert.equal(Buffer.from(link.key, 'base64url').length, 32);
  }
  const same = await deriveLinkKey('k7m2x9qp4tfa', vectors[0]?.salt ?? new Uint8Array(16), 1000, globalThis.crypto.subtle);
  const dashed = await deriveLinkKey('K7M2-X9QP-4TFA', vectors[0]?.salt ?? new Uint8Array(16), 1000, globalThis.crypto.subtle);
  assert.equal(same.key, dashed.key);
});

test('contracts 13.2: deriveLinkKey refuses short passwords and bad iteration counts', async () => {
  await assert.rejects(() => deriveLinkKey('short', new Uint8Array(16), 1000, globalThis.crypto.subtle), RangeError);
  await assert.rejects(() => deriveLinkKey('longenough', new Uint8Array(16), 0, globalThis.crypto.subtle), RangeError);
});
