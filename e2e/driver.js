// @ts-check
/**
 * Helpers that feature specs share. They wait for an observable condition and never sleep for a
 * fixed time where a condition can be polled (see `pollUntil` in e2e/util.js).
 */

import { pollUntil } from './util.js';

/** @typedef {import('@playwright/test').BrowserContext} BrowserContext */
/** @typedef {import('@playwright/test').Page} Page */
/** @typedef {import('@playwright/test').Worker} Worker */

/**
 * Opens a page of the extension in a new tab.
 * @param {BrowserContext} context
 * @param {string} extensionId
 * @param {string} file Extension-relative path, for example `src/options/options.html`.
 * @returns {Promise<Page>}
 */
export async function openExtensionPage(context, extensionId, file) {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/${file}`);
  return page;
}

/**
 * Waits until the service worker answers a trivial evaluation, which shows that its script ran.
 * @param {Worker} serviceWorker
 * @returns {Promise<string>} The extension ID that the worker itself reports.
 */
export async function waitForWorkerReady(serviceWorker) {
  return pollUntil(() => serviceWorker.evaluate(() => chrome.runtime.id), {
    message: 'the service worker did not answer',
  });
}
