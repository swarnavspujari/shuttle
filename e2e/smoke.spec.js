// @ts-check
/**
 * Smoke test: the test copy of the extension loads in Chromium and its service worker registers.
 */

import { waitForWorkerReady } from './driver.js';
import { expect, test } from './fixtures.js';

test('the extension loads and its service worker registers', async ({
  serviceWorker,
  extensionId,
}) => {
  expect(serviceWorker.url()).toBe(`chrome-extension://${extensionId}/src/sw/service-worker.js`);
  expect(await waitForWorkerReady(serviceWorker)).toBe(extensionId);
});

test('the manifest of the test copy is Manifest V3 with a module worker', async ({
  serviceWorker,
}) => {
  const manifest = await serviceWorker.evaluate(() => {
    const { manifest_version, background, name } = chrome.runtime.getManifest();
    const worker = /** @type {{ type?: string }} */ (background ?? {});
    return { manifest_version, type: worker.type, name };
  });
  expect(manifest.manifest_version).toBe(3);
  expect(manifest.type).toBe('module');
  expect(manifest.name).toContain('TEST BUILD');
});
