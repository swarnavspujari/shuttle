// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sendProblem, sendState } from '../../../src/lib/send-state.js';

/** @typedef {import('../../../src/shared/types.js').Job} Job */

/**
 * @param {Job['type']} type
 * @param {Job['state']} state
 * @param {string|null} [code]
 * @returns {Job}
 */
const job = (type, state, code = null) => ({
  id: `v_a:${type}`,
  videoId: 'v_a',
  type,
  state,
  attempts: 0,
  runAfter: 0,
  version: 0,
  error: code ? { code, message: 'x' } : null,
});

const base = { hasServer: true, recording: false, hasRemote: false, jobs: /** @type {Job[]} */ ([]) };

test('no server, still recording or nothing recorded: no send action', () => {
  assert.equal(sendState({ ...base, hasServer: false }).state, 'none');
  assert.equal(sendState({ ...base, recording: true }).state, 'none');
  assert.equal(sendState({ ...base, failed: true }).state, 'none');
});

test('no link and nothing sending it: Send link', () => {
  assert.deepEqual(sendState(base), { state: 'send', code: null, cancellable: false });
  // A finished send that was cancelled before it ended (no link): Send link again.
  assert.equal(sendState({ ...base, jobs: [job('create-remote', 'done')] }).state, 'send');
  // Other jobs (a render) do not count.
  assert.equal(sendState({ ...base, jobs: [job('render', 'pending')] }).state, 'send');
});

test('a running or queued send can be cancelled', () => {
  for (const state of /** @type {const} */ (['pending', 'running'])) {
    assert.deepEqual(sendState({ ...base, jobs: [job('create-remote', state)] }), { state: 'sending', code: null, cancellable: true });
    // The link exists as soon as the server made the video: still sending.
    assert.equal(sendState({ ...base, hasRemote: true, jobs: [job('create-remote', state)] }).state, 'sending');
  }
});

test('a send that waits says why; a refused one failed', () => {
  assert.deepEqual(sendState({ ...base, jobs: [job('create-remote', 'waiting', 'E_SERVER_AUTH')] }), {
    state: 'waiting',
    code: 'E_SERVER_AUTH',
    cancellable: true,
  });
  // Backing off after a failed try.
  assert.equal(sendState({ ...base, jobs: [job('create-remote', 'pending', 'E_SERVER_UNREACHABLE')] }).code, 'E_SERVER_UNREACHABLE');
  // Blocked by the delete of a cancelled copy that cannot reach the server.
  assert.deepEqual(
    sendState({ ...base, jobs: [job('create-remote', 'pending'), job('delete-remote', 'pending', 'E_SERVER_UNREACHABLE')] }),
    { state: 'waiting', code: 'E_SERVER_UNREACHABLE', cancellable: true },
  );
  assert.deepEqual(sendState({ ...base, jobs: [job('create-remote', 'failed', 'E_SERVER_REJECTED')] }), {
    state: 'failed',
    code: 'E_SERVER_REJECTED',
    cancellable: true,
  });
});

test('a video with a link is sent, or waits (not cancellable) while later jobs are stuck', () => {
  assert.deepEqual(sendState({ ...base, hasRemote: true }), { state: 'sent', code: null, cancellable: false });
  assert.equal(sendState({ ...base, hasRemote: true, jobs: [job('create-remote', 'done'), job('publish', 'done')] }).state, 'sent');
  assert.deepEqual(sendState({ ...base, hasRemote: true, jobs: [job('publish', 'waiting', 'E_SERVER_FULL')] }), {
    state: 'waiting',
    code: 'E_SERVER_FULL',
    cancellable: false,
  });
  // The daily transcript limit waits on its own: not a stuck server.
  assert.equal(sendState({ ...base, hasRemote: true, jobs: [job('transcribe', 'waiting', 'E_AI_LIMIT')] }).state, 'sent');
  // A failed job is shown where it belongs (Try again on the transcript or the trim).
  assert.equal(sendState({ ...base, hasRemote: true, jobs: [job('render', 'failed', 'E_PREPARE_FAILED')] }).state, 'sent');
});

test('every problem says what happened and offers what helps', () => {
  assert.deepEqual(sendProblem('E_SERVER_AUTH').action, 'setup');
  assert.deepEqual(sendProblem('E_SERVER_NOT_SHUTTLE').action, 'setup');
  for (const code of ['E_SERVER_FULL', 'E_SERVER_VERSION', 'E_EXTENSION_OLD', 'E_SERVER_REJECTED', 'E_SERVER_UNREACHABLE', 'E_INTERNAL', null]) {
    assert.equal(sendProblem(code).action, 'retry', String(code));
  }
  assert.equal(sendProblem('E_NOT_FOUND').action, null);
  assert.match(sendProblem('E_SERVER_FULL').text, /full/);
  assert.match(sendProblem(null).text, /^Can't reach your server\./);
  for (const code of ['E_SERVER_AUTH', 'E_SERVER_FULL', 'E_SERVER_VERSION', 'E_EXTENSION_OLD', 'E_SERVER_REJECTED', 'E_NOT_FOUND', null]) {
    const { text } = sendProblem(code);
    assert.ok(text.endsWith('.'), text);
    assert.doesNotMatch(text, /error|invalid|failed to|upload|token|worker|bucket/i, text);
  }
});
