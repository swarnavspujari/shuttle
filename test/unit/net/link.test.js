// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isJobProgress, isRecState } from '../../../src/shared/protocol.js';
import { createApi } from '../../../src/net/api.js';
import { parseCreated, parseVideoInfo, parseVideoList } from '../../../src/net/validate.js';
import { fakeFetch, json, ORIGIN, OWNER_KEY, videoInfo, VIDEO_ID } from './fixtures.js';

const HOSTILE = [
  'javascript:alert(1)',
  'data:text/html,<script>1</script>',
  'chrome://extensions',
  'https://phish.example/v/abc',
  `${ORIGIN}.evil.example/v/abc`,
  'http://shuttle.acme.workers.dev/v/abc',
  'https://user:pw@shuttle.acme.workers.dev/v/abc',
];

test('link: parseVideoInfo keeps a link on the server origin and turns every other link into no link', () => {
  const good = `${ORIGIN}/v/abc`;
  assert.equal(parseVideoInfo(videoInfo({ link: good }), ORIGIN).link, good);
  for (const link of HOSTILE) assert.equal(parseVideoInfo(videoInfo({ link }), ORIGIN).link, '', link);
  // No configured origin means no link is trusted.
  assert.equal(parseVideoInfo(videoInfo({ link: good })).link, '');
  // The link must still be a string: the shape check is unchanged.
  assert.throws(() => parseVideoInfo(videoInfo({ link: 5 }), ORIGIN), { name: 'BadShape' });
});

test('link: lists and created videos are checked too', () => {
  const list = parseVideoList({ videos: [videoInfo(), videoInfo({ link: 'javascript:alert(1)' })], nextCursor: null }, ORIGIN);
  assert.equal(list.videos[0]?.link, videoInfo().link);
  assert.equal(list.videos[1]?.link, '');
  assert.equal(parseCreated({ video: videoInfo({ link: 'data:,x' }), upload: null }, ORIGIN).video.link, '');
});

test('link: the client hands out only links on its own origin, and exposes the origin', async () => {
  const hostile = createApi({ origin: ORIGIN, ownerKey: OWNER_KEY, fetchImpl: fakeFetch(() => json(videoInfo({ link: 'javascript:alert(1)' }))).fetch, maxRetries: 0 });
  assert.equal(hostile.origin, ORIGIN);
  assert.equal((await hostile.getVideo(VIDEO_ID)).link, '');
  const honest = createApi({ origin: ORIGIN, ownerKey: OWNER_KEY, fetchImpl: fakeFetch(() => json(videoInfo())).fetch, maxRetries: 0 });
  assert.equal((await honest.getVideo(VIDEO_ID)).link, videoInfo().link);
});

test('link (PoC): the schemes and addresses a hostile server used against tabs.create are all "no link"', () => {
  const extensionId = 'a'.repeat(32);
  for (const link of [
    'javascript:alert(1)',
    'data:text/html,<h1>Shuttle: enter your owner key</h1><input>',
    `chrome-extension://${extensionId}/src/setup/setup.html`,
    'file:///C:/Windows/win.ini',
    'https://example.invalid/x',
    `${ORIGIN}/v/${'a'.repeat(2100)}`,
  ]) {
    assert.equal(parseVideoInfo(videoInfo({ link }), ORIGIN).link, '', link.slice(0, 40));
  }
});

test('link (PoC): a bad or oversize link never breaks the recording state or the progress message', () => {
  const state = {
    sessionId: '3f1c9d2e-7a4b-4c8e-9b1a-5d6e7f809a1b', videoId: 'v_AAAAAAAAAAAAAAAAAAAAAA', kind: 'video', source: 'tab', state: 'recording', tabId: 7, windowId: 1,
    startedAt: 1_700_000_000_000, activeMs: 5000, clockAt: 1_700_000_005_000, limitMs: 7_200_000, micOn: true, micMuted: false,
    cameraOn: false, cameraHidden: false, captureSteps: false, stepCount: 0, server: 'sending', link: null, stopReason: null, warning: null,
  };
  if (!isRecState(state)) assert.fail('the base state must be valid; fix the fixture');
  for (const bad of ['javascript:alert(1)', `${ORIGIN}/v/${'a'.repeat(5000)}`]) {
    // What the offscreen document does with the server's reply: the validated link ('' means none) goes into the state.
    const link = parseVideoInfo(videoInfo({ link: bad }), ORIGIN).link || null;
    assert.equal(link, null);
    assert.ok(isRecState({ ...state, link }), 'rec state still validates');
    assert.ok(isJobProgress({ sending: null, preparing: false, transcript: null, edit: 'idle', server: 'sending', removal: 'none', link }), 'progress still validates');
  }
  // Without the check an oversize link would have made the message invalid.
  assert.ok(!isRecState({ ...state, link: `${ORIGIN}/v/${'a'.repeat(5000)}` }));
});
