# Development

How to set up a machine, run the checks, read CI and change Shuttle safely. For the rules of the
code, read [CONTRIBUTING.md](../CONTRIBUTING.md).

## Set up

You need Git and Node.js. `.nvmrc` names the version that CI uses (24). The `engines` field in
`package.json` requires 22.12 or later. You need a Chromium browser, version 120 or later, to load
the extension. The GitHub CLI (`gh`) is optional and only needed for repository and release work.

1. Clone the repository: `git clone https://github.com/swarnavspujari/shuttle` and open the folder.
2. Install the development tools from the lock file: `npm ci`. CI uses `npm ci --ignore-scripts`,
   and no development package needs an install script. Use the same option when you want the safer
   install.
3. Run `npm run check`. The policy check, the type check and the unit tests must pass.
4. To run end-to-end tests you need a Chromium that Playwright can start. Run
   `npx playwright install chromium`. If you already have a Chromium or Chrome and do not want
   another download, set `SHUTTLE_CHROMIUM_PATH` to its executable (in PowerShell:
   `$env:SHUTTLE_CHROMIUM_PATH = 'C:\path\to\chrome.exe'`).
5. Run the smoke spec: `npm run test:e2e`.

## Load the extension

There is no build step. Open `chrome://extensions`, turn on **Developer mode**, click **Load
unpacked** and pick the repository folder. After each edit, click **Reload** on the Shuttle card.

Never load the folder that the end-to-end tests build in the temporary directory, and never load
`dist/`. The extension ID comes from the folder path. A new path is a new extension with default
settings.

## Commands

| Task | Command |
|---|---|
| Policy, type check and unit tests | `npm run check` |
| The policy check only | `npm run policy` |
| The type check only | `npm run typecheck` |
| All unit tests | `npm test` |
| One unit test file | `node --test test/unit/policy.test.js` |
| All end-to-end tests | `npm run test:e2e` |
| One end-to-end spec | `npx playwright test e2e/smoke.spec.js` |
| Build the release zip | `npm run package` |

Run `npm run check` before every commit.

The end-to-end tests build a test copy of the extension in a temporary folder
(`e2e/build-extension.mjs`), start one Chromium for each test with that copy loaded, and delete
the copy when the run ends. The copy is named "Shuttle TEST BUILD". Hooks for tests go into the
copy, never into `src/`.

## Continuous integration

**CI is parked for now.** The workflows are in `ci/workflows/`, not `.github/workflows/`, because
the owner's GitHub login cannot push workflow files yet. Nothing runs on GitHub. Run
`npm run check` and `npm run test:e2e` on your machine instead, and `npm test` in `server/` for a
server change. [ci/README.md](../ci/README.md) says how to turn CI on. What follows describes it as
it works once it is on.

`ci/workflows/ci.yml` (`.github/workflows/ci.yml` once CI is on) runs on every push to `main`, on every pull request and on demand. A new
push to a pull request cancels the older run of the same pull request. A run on `main` is never
cancelled.

| Job | Name on GitHub | What it does |
|---|---|---|
| `verify` | Verify | Checks the lock file, builds the zip twice and compares the two, installs the tools, checks the npm signatures, and runs `npm run check`. |
| `e2e` | E2E | Runs every spec in `e2e/` in one job. |
| `gate` | **CI result** | Passes only when every other job passed. |

Rules:

- **CI result** is the one check to require before a merge. It always runs.
- Playwright retries a failed test once in CI. A test that passes only on the retry is flaky. The
  job summary lists it, and the job keeps its report. Do not raise the retries. Find the cause.
- On a failure, download the artifact `playwright-report` and run
  `npx playwright show-report <folder>` on it.
- The browser is cached. The cache key has the hash of `package-lock.json`.
- Browsers per job come from the repository variable `E2E_WORKERS` (default 3), read as
  `SHUTTLE_E2E_WORKERS`. The value must be a whole number from 1 to 8.
- All actions are pinned by full commit hash with the version in a comment. Dependabot proposes
  updates. Review each pull request and keep the hash pin.
- When the end-to-end suite is too long for one job, split it with Playwright's `--shard` in an
  `e2e` matrix. Keep the `gate` job and its name.

## Add a permission

A permission gives the extension more access to the browser. Add one only when a feature needs it
and no smaller permission works. A new permission with an install warning also disables the
extension for every store user until they accept it.

1. Write down the feature, the reason, and why no smaller permission works.
2. Do a security review. Describe what the permission allows in practice and what the code limits
   itself to. Ask a second person to review.
3. Add the permission to `manifest.json`.
4. Add it to `scripts/permissions-baseline.json`, and keep the list sorted. The policy check fails
   when the manifest and the baseline differ.
5. Update [threat-model.md](threat-model.md), [privacy.md](privacy.md) and the Security section of
   [../CHANGELOG.md](../CHANGELOG.md) in the same commit.
6. Run `npm run check`.
7. Release as usual. The release notes compare the permissions with the previous tag and call out a
   change in bold.

Do not add `host_permissions`, `optional_permissions`, `content_scripts` or
`externally_connectable`. The policy check forbids these keys. `optional_host_permissions` and
`web_accessible_resources` are allowed only as the exact values in the baseline. A change to
either list needs its own review.

## Repository layout

| Path | Content |
|---|---|
| `manifest.json` | The extension manifest (Manifest V3). |
| `src/sw/` | The service worker. |
| `src/shared/` | Constants and types shared by the parts. |
| `src/lib/` | Pure functions (no `chrome.*`, no DOM). |
| `src/net/` | The only code that may call `fetch`: the client of your own server. |
| `server/` | The server: a Cloudflare Worker with R2 and D1, deployed with wrangler. It is not part of the extension zip. |
| `src/ui/` | The look of the extension pages (see [design-system.md](design-system.md)). |
| `icons/` | Extension icons. |
| `design/` | Design sources. Not packaged. |
| `scripts/` | Policy check, packaging, repository settings and enable-CI scripts, and the permissions baseline. |
| `test/unit/` | Unit tests (`node:test`). |
| `e2e/` | End-to-end tests (Playwright) and the builder of the test copy. |
| `.github/` | Helper scripts for CI and release, templates, Dependabot settings. |
| `ci/` | The CI and release workflows, parked until CI is turned on (see [ci/README.md](../ci/README.md)). |
| `docs/` | The documentation. |

## Pitfalls

- The extension ID comes from the install folder path. A new path loses settings.
- A zip is comparable only when you build it with the same Node.js major version. A different
  version can compress differently.
- The service worker must not call a `chrome.*` API while its script first runs, except to
  register listeners.
- The policy check scans `src/` with the extension rules and does not scan `server/` with them. `server/` has its own two rules: no `eval` or `new Function`, and no `http://` text (the tests in `server/test/` may use `http://`).
