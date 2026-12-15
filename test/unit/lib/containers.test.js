// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { containerOf, extensionOf, finalContainer, finalContainerFor, finalFileName } from '../../../src/lib/containers.js';

test('containerOf and extensionOf read a recorder type or a container', () => {
  assert.equal(containerOf('video/webm;codecs=avc1.640028,opus'), 'video/webm');
  assert.equal(containerOf('video/mp4;codecs=avc1,mp4a.40.2'), 'video/mp4');
  assert.equal(containerOf(null), 'video/webm');
  assert.equal(extensionOf('video/mp4'), 'mp4');
  assert.equal(extensionOf('video/webm;codecs=vp9,opus'), 'webm');
});

test('the tidy pass puts H.264 in MP4 and keeps VP8 and VP9 in WebM', () => {
  assert.equal(finalContainerFor('video/webm', 'avc'), 'video/mp4');
  assert.equal(finalContainerFor('video/mp4', 'avc'), 'video/mp4');
  assert.equal(finalContainerFor('video/webm', 'vp9'), 'video/webm');
  assert.equal(finalContainerFor('video/webm', 'vp8'), 'video/webm');
  assert.equal(finalContainerFor('video/webm', null), 'video/webm');
});

test('the final file name follows finalMimeType, else the original container', () => {
  assert.equal(finalFileName({ mimeType: 'video/webm', finalMimeType: 'video/mp4' }), 'final.mp4');
  assert.equal(finalFileName({ mimeType: 'video/webm' }), 'final.webm');
  assert.equal(finalFileName({ mimeType: 'video/mp4', finalMimeType: null }), 'final.mp4');
  assert.equal(finalContainer({ mimeType: 'video/webm', finalMimeType: 'video/mp4' }), 'video/mp4');
});
