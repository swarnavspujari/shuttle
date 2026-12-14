// @ts-check
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pbkdf2Sync, randomBytes } from 'node:crypto';
import { makeVerifier, checkVerifier, pepperBytes } from '../src/password.js';
import { makeEnv, call, createVideo, linkKey, expectedVerifier, b64u } from './helpers.js';
import { deriveKey, normalizePassword } from '../public/assets/v1/viewer.js';

test('T-04b verifier = base64url(SHA-256(key ‖ pepper)); changes with the pepper; constant-time check', async () => {
  const key = randomBytes(32).toString('base64url');
  const pepperA = b64u(32);
  const pepperB = b64u(32);
  const vA = await makeVerifier(key, /** @type {Uint8Array} */ (pepperBytes(pepperA)));
  assert.equal(vA, expectedVerifier(key, pepperA));
  assert.notEqual(vA, await makeVerifier(key, /** @type {Uint8Array} */ (pepperBytes(pepperB))));
  assert.equal(await checkVerifier(key, vA, /** @type {Uint8Array} */ (pepperBytes(pepperA))), true);
  assert.equal(await checkVerifier(key, vA, /** @type {Uint8Array} */ (pepperBytes(pepperB))), false, 'a leaked row is useless without the pepper');
  assert.equal(await checkVerifier(randomBytes(32).toString('base64url'), vA, /** @type {Uint8Array} */ (pepperBytes(pepperA))), false);
  assert.equal(await checkVerifier('short', vA, /** @type {Uint8Array} */ (pepperBytes(pepperA))), false);
  assert.equal(pepperBytes(undefined), null);
  assert.equal(pepperBytes('short'), null);
});

test('S-09 AC4: PATCH with a LinkKey stores salt, 600000, SHA-256(key ‖ pepper); no key stored; version +1; other iterations → 400', async () => {
  const { env } = makeEnv();
  const { video } = await createVideo(env);
  const k = linkKey('k7m2-x9qp-4tfa');
  const res = await call(env, 'PATCH', `/api/videos/${video.id}`, { json: { password: k } });
  assert.equal(res.status, 200);
  const row = env.DB.get('SELECT * FROM videos WHERE id = ?', video.id);
  assert.equal(row.password_salt, k.salt);
  assert.equal(row.password_iter, 600000);
  assert.equal(row.password_verifier, expectedVerifier(k.key, env.PASSWORD_PEPPER));
  assert.equal(row.password_version, 1);
  assert.ok(!JSON.stringify(row).includes(k.key), 'derived key not stored');
  const bad = await call(env, 'PATCH', `/api/videos/${video.id}`, { json: { password: { ...k, iterations: 100000 } } });
  assert.equal(bad.status, 400);
  assert.equal(env.DB.get('SELECT password_version FROM videos WHERE id = ?', video.id).password_version, 1);
});

test('no pepper configured → setting a password is refused with 500, nothing stored', async () => {
  const { env } = makeEnv({ vars: { PASSWORD_PEPPER: '' } });
  const { video } = await createVideo(env);
  const errors = [];
  const orig = console.error;
  console.error = (...a) => errors.push(a.join(' '));
  try {
    const res = await call(env, 'PATCH', `/api/videos/${video.id}`, { json: { password: linkKey('k7m2x9qp4tfa') } });
    assert.equal(res.status, 500);
    assert.equal((await res.json()).error.code, 'E_INTERNAL');
  } finally {
    console.error = orig;
  }
  assert.equal(env.DB.get('SELECT password_verifier FROM videos WHERE id = ?', video.id).password_verifier, null);
});

test('T-25 viewer.js key derivation equals Node pbkdf2Sync for 3 vectors (and normalizes like the extension)', async () => {
  const vectors = [
    { password: 'k7m2-x9qp-4tfa', salt: Buffer.alloc(16, 1) },
    { password: 'K7M2 X9QP 4TFA', salt: Buffer.from('000102030405060708090a0b0c0d0e0f', 'hex') },
    { password: 'Ünïcödé-pässwörd', salt: randomBytes(16) },
  ];
  for (const { password, salt } of vectors) {
    const expected = pbkdf2Sync(password.normalize('NFC').replace(/[\s-]/g, '').toLowerCase(), salt, 600000, 32, 'sha256').toString('base64url');
    const got = await deriveKey(password, salt.toString('base64url'), 600000);
    assert.equal(got, expected, password);
  }
  assert.equal(normalizePassword('K7M2-X9QP 4tfa'), 'k7m2x9qp4tfa');
  assert.equal(normalizePassword('é'), 'é');
});
