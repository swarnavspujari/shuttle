// @ts-check
/**
 * Playwright configuration for the Shuttle end-to-end tests.
 *
 * - One project, "chromium". Every test launches its own Chromium process with its own temporary
 *   profile folder and the extension loaded (see e2e/fixtures.js). The extension copy is built
 *   once per run by e2e/global-setup.mjs and only read by the tests.
 * - Workers: local runs use one worker. CI sets SHUTTLE_E2E_WORKERS from the repository variable
 *   E2E_WORKERS (default 3, see ci/workflows/ci.yml, parked until CI is on).
 * - CI runs the whole suite as one job. There is no sharding. When the suite gets too long for one
 *   job, add `--shard` to the workflow (a matrix of shards) and keep the "CI result" gate.
 * - CI retries a failed test once. A test that passes only on the retry is "flaky": it is not a
 *   failure, but .github/scripts/e2e-summary.mjs reports it in the job summary.
 * - Browser: CI uses the browser that `npx playwright install chromium` downloads. Locally, set
 *   SHUTTLE_CHROMIUM_PATH to a Chromium or Chrome executable to use that browser instead (see
 *   e2e/fixtures.js).
 */

import { defineConfig } from '@playwright/test';

const isCI = Boolean(process.env['CI']);

/** Largest accepted value of SHUTTLE_E2E_WORKERS (one Chromium per worker). */
const MAX_WORKERS = 8;

/** @returns {number} Number of workers: SHUTTLE_E2E_WORKERS, or 1. */
function workerCount() {
  const raw = process.env['SHUTTLE_E2E_WORKERS'];
  if (raw === undefined || raw === '') return 1;
  const count = Number(raw);
  if (!Number.isInteger(count) || count < 1 || count > MAX_WORKERS) {
    throw new Error(
      `SHUTTLE_E2E_WORKERS must be a whole number from 1 to ${MAX_WORKERS}, not "${raw}"`,
    );
  }
  return count;
}

export default defineConfig({
  testDir: 'e2e',
  testMatch: '**/*.spec.js',
  outputDir: 'test-results',
  globalSetup: './e2e/global-setup.mjs',
  fullyParallel: true,
  workers: workerCount(),
  retries: isCI ? 1 : 0,
  forbidOnly: isCI,
  // CI: end the run with a report before the step timeout of the workflow (6 min) kills it.
  globalTimeout: isCI ? 5 * 60_000 : 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: isCI
    ? [
        ['list'],
        ['html', { open: 'never' }],
        // Read by .github/scripts/e2e-summary.mjs (job summary, flaky-test report).
        ['json', { outputFile: 'test-results/results.json' }],
      ]
    : [['list'], ['html', { open: 'never' }]],
  projects: [{ name: 'chromium' }],
});
