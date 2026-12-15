// @ts-check
/**
 * Playwright fixtures: a Chromium with the test copy of the extension loaded, and its service
 * worker.
 *
 * Every test gets its own browser process and its own temporary profile folder, so tests share no
 * state and can run in parallel. The extension copy is built once per run (e2e/global-setup.mjs).
 * The browser is Playwright's Chromium in the new headless mode (the old headless shell has no
 * extension support). To use another browser, set SHUTTLE_CHROMIUM_PATH to its executable.
 */

import { chromium, test as base } from '@playwright/test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { EXTENSION_DIR_ENV, EXTENSION_ID_ENV } from './build-extension.mjs';

/** @typedef {import('@playwright/test').BrowserContext} BrowserContext */
/** @typedef {import('@playwright/test').Worker} Worker */

/** The service worker script of the extension, as the end of its URL. */
export const SERVICE_WORKER_SUFFIX = '/src/sw/service-worker.js';

/** @returns {string} The folder of the test copy of the extension. */
export function extensionDir() {
  const dir = process.env[EXTENSION_DIR_ENV];
  if (!dir) throw new Error(`${EXTENSION_DIR_ENV} is not set: the global setup did not run`);
  return dir;
}

/**
 * Which browser to launch: SHUTTLE_CHROMIUM_PATH when it is set, else Playwright's Chromium. Every
 * launch in e2e/ uses this, so one variable pins the browser of the whole run.
 * @returns {{ executablePath: string } | { channel: string }}
 */
export function browserChoice() {
  const executablePath = process.env['SHUTTLE_CHROMIUM_PATH'] || undefined;
  return executablePath ? { executablePath } : { channel: 'chromium' };
}

/**
 * @param {{ extensionDir: string, extraArgs?: readonly string[] }} options
 * @returns {Promise<{ context: BrowserContext, profileDir: string }>}
 */
export async function launchExtensionContext({ extensionDir: dir, extraArgs = [] }) {
  const profileDir = await fs.mkdtemp(path.join(os.tmpdir(), 'shuttle-e2e-'));
  // Lets chrome.tabCapture capture a tab without a click on the toolbar button (see
  // e2e/build-extension.mjs).
  const id = process.env[EXTENSION_ID_ENV];
  const allowlist = id ? [`--allowlisted-extension-id=${id}`] : [];
  const context = await chromium.launchPersistentContext(profileDir, {
    ...browserChoice(),
    headless: true,
    // Playwright mutes audio by default, and a muted tab gives silent tab capture. The recorder
    // specs need the sound of the tab (the fixture page plays a quiet tone).
    ignoreDefaultArgs: ['--mute-audio'],
    args: [
      `--disable-extensions-except=${dir}`,
      `--load-extension=${dir}`,
      ...allowlist,
      ...extraArgs,
    ],
  });
  return { context, profileDir };
}

/**
 * Returns the extension's service worker (waits for it when it has not started yet).
 * @param {BrowserContext} context
 * @param {number} [timeoutMs]
 * @returns {Promise<Worker>}
 */
export async function findServiceWorker(context, timeoutMs = 15_000) {
  /** @param {Worker} w */
  const isOurs = (w) =>
    w.url().startsWith('chrome-extension://') && w.url().endsWith(SERVICE_WORKER_SUFFIX);
  const existing = context.serviceWorkers().find(isOurs);
  if (existing) return existing;
  return context.waitForEvent('serviceworker', { predicate: isOurs, timeout: timeoutMs });
}

/**
 * @typedef {object} TestFixtures
 * @property {string[]} extraBrowserArgs Option. More Chromium switches.
 * @property {BrowserContext} context A browser with the extension loaded.
 * @property {Worker} serviceWorker The service worker of the extension.
 * @property {string} extensionId The ID of the loaded extension.
 */

/** @type {Record<string, unknown>} */
const fixtures = {
  extraBrowserArgs: [[], { option: true }],

  context: async (
    /** @type {{ extraBrowserArgs: string[] }} */ { extraBrowserArgs },
    /** @type {(context: BrowserContext) => Promise<void>} */ use,
  ) => {
    const { context, profileDir } = await launchExtensionContext({
      extensionDir: extensionDir(),
      extraArgs: extraBrowserArgs,
    });
    try {
      await use(context);
    } finally {
      await context.close();
      await fs.rm(profileDir, { recursive: true, force: true }).catch(() => undefined);
    }
  },

  serviceWorker: async (
    /** @type {{ context: BrowserContext }} */ { context },
    /** @type {(worker: Worker) => Promise<void>} */ use,
  ) => {
    await use(await findServiceWorker(context));
  },

  extensionId: async (
    /** @type {{ serviceWorker: Worker }} */ { serviceWorker },
    /** @type {(id: string) => Promise<void>} */ use,
  ) => {
    await use(new URL(serviceWorker.url()).host);
  },
};

/**
 * @typedef {import('@playwright/test').TestType<
 *   import('@playwright/test').PlaywrightTestArgs &
 *     import('@playwright/test').PlaywrightTestOptions & TestFixtures,
 *   import('@playwright/test').PlaywrightWorkerArgs &
 *     import('@playwright/test').PlaywrightWorkerOptions
 * >} ExtendedTest
 */

// Playwright's `extend` cannot infer fixture types from a JSDoc-typed object, so the result gets
// its type by a cast.
export const test = /** @type {ExtendedTest} */ (
  /** @type {unknown} */ (base.extend(/** @type {any} */ (fixtures)))
);

export const { expect } = test;
