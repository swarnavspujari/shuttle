// @ts-check
/** The server version check (contracts 6.2 E_SERVER_VERSION): a server older than the extension can use. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { API_VERSION } from '../../../src/shared/constants.js';
import { MIN_SERVER_API, SERVER_UPDATE_COMMANDS, serverApiState, serverNeedsUpdate } from '../../../src/lib/server-version.js';

test('the minimum server API is a whole number the extension itself speaks', () => {
  assert.ok(Number.isInteger(MIN_SERVER_API) && MIN_SERVER_API >= 1);
  assert.ok(MIN_SERVER_API <= API_VERSION, 'the extension cannot need a newer server than the one it was written for');
});

test('serverApiState: ok inside [minimum, extension], older below it, newer above it', () => {
  assert.equal(serverApiState(MIN_SERVER_API), 'ok');
  assert.equal(serverApiState(API_VERSION), 'ok');
  assert.equal(serverApiState(MIN_SERVER_API - 1), 'older');
  assert.equal(serverApiState(0), 'older');
  assert.equal(serverApiState(API_VERSION + 1), 'newer');
  // With a later extension that still accepts the first API:
  assert.equal(serverApiState(1, { min: 1, mine: 3 }), 'ok');
  assert.equal(serverApiState(2, { min: 2, mine: 3 }), 'ok');
  assert.equal(serverApiState(1, { min: 2, mine: 3 }), 'older');
  assert.equal(serverApiState(4, { min: 2, mine: 3 }), 'newer');
});

test('serverApiState: a server that does not say its version (or says nonsense) is an old one', () => {
  for (const v of [undefined, null, '', 'one', NaN, -1, 1.5, {}, []]) assert.equal(serverApiState(v), 'older', String(v));
  assert.equal(serverApiState('1'), 'ok', 'a number sent as text still counts');
});

test('serverNeedsUpdate is true only for an older server (a newer one needs the extension updated)', () => {
  assert.equal(serverNeedsUpdate(MIN_SERVER_API), false);
  assert.equal(serverNeedsUpdate(undefined), true);
  assert.equal(serverNeedsUpdate(0), true);
  assert.equal(serverNeedsUpdate(API_VERSION + 1), false);
});

test('the two update commands match docs/guides/update.md', () => {
  assert.equal(SERVER_UPDATE_COMMANDS.length, 2);
  const doc = readFileSync(new URL('../../../docs/guides/update.md', import.meta.url), 'utf8');
  const section = doc.slice(doc.indexOf('## Update your server'));
  assert.ok(section.length > 10, 'update.md has an "Update your server" section');
  for (const line of SERVER_UPDATE_COMMANDS) assert.ok(section.includes(line), line);
});
