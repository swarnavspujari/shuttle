# Contributing to Shuttle

Shuttle is small on purpose: no runtime dependencies in the extension, no build step, a network
call only to your own server (and only in `src/net/`), and as few permissions as the features
allow. These rules keep it that way and keep each change easy to
review. Read [docs/development.md](docs/development.md) first for setup and the daily commands.

## Before you start

- Open an issue for anything bigger than a bug fix, so you do not build something that cannot
  merge. A change that adds a permission, a network call or a dependency needs a strong reason.
- Report a vulnerability privately, as described in [SECURITY.md](SECURITY.md).

## Setup and commands

```text
npm ci               Install the development tools from the lock file.
npm run check        Policy check, type check and unit tests. Run it before every commit.
npm run policy       The policy check alone.
npm run typecheck    The type check alone.
npm test             The unit tests alone.
npm run test:e2e     The end-to-end tests (Playwright, real Chromium).
npm run package      Build dist/shuttle-<version>.zip, its .sha256 file and dist/shuttle.zip.
                     (A release uploads the same three files.)
```

To try a change, load the repository folder with **Load unpacked** and click **Reload** on the
extension card after each edit. The details, including how to run one end-to-end spec, are in
[docs/development.md](docs/development.md).

## Code rules

- **Zero runtime dependencies.** The files in `src/` are the files the browser runs. Do not add a
  bundler or a build step.
- **The server is separate.** `server/` is a Cloudflare Worker with R2 and D1 (plain JavaScript
  ES modules with JSDoc, deployed with wrangler). It is not in the extension zip, and the extension
  rules below do not apply to it.
- The service worker and the extension pages are ES modules.
- Put logic in pure functions in `src/lib/` (no `chrome.*`, no DOM). Keep the code that touches
  browser APIs thin.
- The service worker holds no state in memory, because the browser can stop it at any time.
- Start every JavaScript file with `// @ts-check` and describe types with JSDoc.
  `npm run typecheck` must be clean.
- Use 2 spaces, single quotes, semicolons and lines up to 100 characters. The `.editorconfig`
  file sets the rest.
- Name units: a plain name is CSS px, `...Px` is device px, `...Ms` is milliseconds.
- A message for the user is short, plain, and contains no page data.
- Use the words in [docs/design-system.md](docs/design-system.md) ("Voice" and "Banned words") in
  the interface, and keep the code's internal names out of it.

## Security rules

Two groups of rules apply. `npm run policy` enforces the first group. A reviewer enforces the
second, because a script cannot.

### Enforced by `npm run policy`

The command reads `manifest.json`, every `.js`, `.mjs`, `.html`, `.css` and `.svg` file in
`src/`, the `.svg` files in `icons/`, and the files in `vendor/`. It prints `file:line: message`
for each finding and exits with code 1. The code is in `scripts/lib/policy.mjs`, and the tests
are in `test/unit/policy.test.js` (one test per rule below). The reasons are in
[docs/contracts.md](docs/contracts.md) section 18.

It is a pattern-based lint. It catches mistakes and plain misuse. It does not stop a determined
author, because computed names and aliases get past it. Review is the control for that.

A path that ends in `/` below is a folder, and any other path is one file.

- **Code from strings.** No `eval`, no `new Function`, no string argument to `setTimeout` or
  `setInterval`, no `importScripts`. No dynamic `import()`, except one exact line in
  `src/page/steps.js`: `import(chrome.runtime.getURL('src/page/steps-core.js'))`.
- **Markup from strings.** No `innerHTML`, `outerHTML`, `insertAdjacentHTML` or `document.write`.
  Build DOM with `createElement` and `textContent`.
- **Network.** `fetch` only in `src/net/`, the one audited module that talks to your own server.
  No `XMLHttpRequest`, `WebSocket`, `EventSource` or `sendBeacon` anywhere. No `http://` or
  `https://` text in `src/`: the server address comes from the settings. No `@import` and no
  remote `url()` in CSS.
- **Server code.** In `server/`: no `eval`, no `new Function` and no `http://` text (the tests in
  `server/test/` may use `http://` for their local server). Nothing else is checked by the
  command. `server/test/policy.test.js` adds the rules for `server/src/` and `server/public/`:
  no `fetch(` at all and no `http(s)://` text.
- **Inline code in HTML.** No inline `<script>` or `<style>`, no `style` attribute, no `on...`
  handler and no `javascript:` URL. Every script has `type="module"`.
- **Type check header.** Every JavaScript file in `src/` starts with `// @ts-check`.
- **Message listeners.** `runtime.onMessage` only in `src/sw/`, `src/offscreen/`,
  `src/page/host.js` and `src/page/steps.js`. Every other file reads the state from
  `chrome.storage.session`. A new folder in `src/` may not listen until it is added to the list.
- **Other extensions and the page's world.** No `onMessageExternal` and no `onConnectExternal` in
  `src/`. No `world: 'MAIN'` in `src/`: page scripts run in the isolated world and never in the
  page's own.
- **Local data.** IndexedDB (`indexedDB`, `IDBFactory`) and the origin private file system
  (`getDirectory(`, `createSyncAccessHandle`, `createWritable`) only in `src/store/`. No
  `localStorage`, `sessionStorage` or Cache Storage anywhere. No file pickers
  (`showSaveFilePicker`, `showOpenFilePicker`): saving uses `chrome.downloads`. The one exception is
  `showDirectoryPicker` in `src/ui/folder-access.js`: the folder the owner picks for copies, which
  `chrome.downloads` cannot reach. Writes to it go through `src/store/folder-writer.js`. No `setAccessLevel` and no `chrome.storage.sync`: the session storage stays
  readable by extension pages only, and nothing is synced to an account.
- **Permissions.** `chrome.permissions.request` only in `src/popup/`, `src/options/`, `src/setup/`
  and `src/review/check-panel.js`. `chrome.permissions.remove` only in `src/options/` and
  `src/net/server-config.js`. Both need a click on an extension page.
- **Capture.** `tabs.captureVisibleTab` only in `src/sw/` and `src/popup/`. `chrome.tabCapture`
  only in `src/sw/`. `chrome.desktopCapture` only in `src/recorder/`. `MediaStreamTrackProcessor`,
  `MediaStreamTrackGenerator` and `AudioWorklet` only in `src/offscreen/`. No `getDisplayMedia`
  and no `documentPictureInPicture` anywhere.
- **Downloads.** `chrome.downloads` only in `src/review/` and `src/library/`, and a file that
  calls `chrome.downloads.download` also calls `URL.createObjectURL` (the URL is a blob made in
  that file, never a remote address).
- **The owner key.** The names `ownerKey` and `getSecret(` only in `src/net/`, `src/store/` and
  `src/setup/`.
- **Clipboard.** No `clipboard.read` and no `clipboard.readText`. No `new ClipboardEvent`,
  `new DragEvent` or `new DataTransfer` anywhere in `src/`.
- **Test hooks.** The names `shuttleDebug` and `__shuttleTest` do not appear in `src/`. Only
  `e2e/build-extension.mjs` may add hooks, to its own copy of the extension.
- **Manifest.** `permissions` equals `scripts/permissions-baseline.json` (compared sorted). The
  Content Security Policy of the extension pages equals the baseline string. `incognito` is
  `not_allowed`. It is Manifest V3 with a module service worker. Two keys are allowed in exactly
  one form: `optional_host_permissions` equal to `["<all_urls>"]` (asked once, at run time), and
  `web_accessible_resources` with one entry equal to the baseline (the frames, the components
  and three pure modules for the page scripts, for `<all_urls>`, with `use_dynamic_url: true`).
  These keys are forbidden: `host_permissions`, `optional_permissions`, `content_scripts`,
  `externally_connectable`, `sandbox` and `key` (page scripts are injected with
  `chrome.scripting`, never declared). Every file that the manifest names exists.
- **Vendored files.** `vendor/` holds third-party files that were reviewed and pinned. They are
  not scanned by the rules above, so each must match its SHA-256 in `vendor/CHECKSUMS`, and any
  other file in `vendor/` fails. A new one needs an entry in [NOTICE.md](NOTICE.md).
- **Package contents.** Every file type that the zip would ship from `src/` has a policy scanner.
  (`*.d.ts` and `README.md` are not shipped.)

### Enforced by review

Nothing in the policy command checks these. A reviewer looks for each one in every change.

1. **Permissions.** The policy command compares the manifest with the baseline, but a person
   decides whether a permission is right. A new permission needs a security review, and an update
   that adds a permission with a warning disables the extension for every store user until they
   accept it. The steps are in [docs/development.md](docs/development.md#add-a-permission).
2. **Message receivers.** Every message receiver checks the sender and the exact shape of the
   message before it does anything else.
3. **The clipboard is write-only.** Shuttle never reads it. A write starts in a trusted gesture.
4. **Trusted events only.** A page script that reacts to input checks `event.isTrusted`.
5. **One destination.** Data leaves the browser only through `src/net/`, to the server that the user
   set. A copy in a folder is written only when the owner picked that folder, and only to files
   that Shuttle made there (contracts 8.5). A change that adds another destination, an analytics call or a remote resource is
   rejected.
6. **No new external surface.** No `onMessageExternal`, no `onConnectExternal`, no `world: 'MAIN'`,
   no synthetic event.

## Tests

- Unit tests use `node:test`, one file per module: `test/unit/<module>.test.js`. Run `npm test`.
- End-to-end tests use Playwright with the extension loaded in Chromium. Run `npm run test:e2e`.
  [docs/development.md](docs/development.md) shows how to run one spec.
- A fix comes with a test that fails without it.
- `npm run check` must pass before a commit. Once CI is on, it runs the same check, plus the
  end-to-end tests. CI is parked for now (see [ci/README.md](ci/README.md)), so run
  `npm run test:e2e` yourself before you push a change to `src/`, and `npm test` in `server/`
  before you push a change to `server/`.

## Documents

- Change a document in the same commit as the code it describes.
- Write plainly: short sentences, active voice, one idea per sentence. Lead with what the reader
  needs. State the reason when a rule looks odd.
- Put user-facing steps in `docs/guides/`. Put engineering detail in the other files under `docs/`.

## Commits and pull requests

- Use Conventional Commits: `feat(scope): ...`, `fix(scope): ...`, `test(scope): ...`,
  `docs: ...`, `ci: ...`, `chore: ...`.
- The pull request title becomes the squash commit message, so write it as a Conventional Commit.
- Merge only when the **CI result** check is green. While CI is parked, run the checks above
  yourself and say in the pull request that they passed.

## Borrowed code

Take code only from MIT, BSD or Apache-2.0 sources. Record each source in [NOTICE.md](NOTICE.md)
with its license. Do not copy code from GPL or AGPL projects.
