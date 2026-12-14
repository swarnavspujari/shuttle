// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { classify, describeDevices, requestDevices } from '../../src/welcome/devices-flow.js';

const stream = (/** @type {string} */ id) => /** @type {any} */ ({ id, getVideoTracks: () => [], addTrack() {} });
const fail = (/** @type {string} */ name) => Object.assign(new Error(name), { name });

test('both allowed with one request', async () => {
  const r = await requestDevices(async () => stream('both'));
  assert.deepEqual({ mic: r.mic, camera: r.camera }, { mic: 'granted', camera: 'granted' });
  assert.equal(describeDevices(r).text, 'Microphone and camera allowed');
});

test('camera refused, microphone allowed: the camera sentence', async () => {
  const r = await requestDevices(async (c) => {
    if (c.video) throw fail('NotAllowedError');
    return stream('mic');
  });
  assert.deepEqual({ mic: r.mic, camera: r.camera }, { mic: 'granted', camera: 'denied' });
  assert.equal(
    describeDevices(r).text,
    "Microphone allowed. Camera not allowed, so videos won't show your face. You can change this in Chrome's site settings.",
  );
});

test('both refused: Chrome blocked it, with the three fix steps', async () => {
  const r = await requestDevices(async () => {
    throw fail('NotAllowedError');
  });
  assert.deepEqual({ mic: r.mic, camera: r.camera }, { mic: 'denied', camera: 'denied' });
  assert.deepEqual(describeDevices(r), { tone: 'warn', text: 'Chrome blocked the microphone for Shuttle.', blocked: true });
});

test('no microphone hardware', async () => {
  const r = await requestDevices(async () => {
    throw fail('NotFoundError');
  });
  assert.equal(r.mic, 'missing');
  assert.equal(describeDevices(r).text, "We didn't find a microphone. Plug one in and click Allow again.");
  assert.equal(describeDevices(r).blocked, false);
});

test('classify', () => {
  assert.equal(classify(fail('NotFoundError')), 'missing');
  assert.equal(classify(fail('NotAllowedError')), 'denied');
  assert.equal(classify(null), 'denied');
});
