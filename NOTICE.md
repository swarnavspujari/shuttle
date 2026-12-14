# Notices

Shuttle has no runtime npm dependencies. This file lists the third-party file that ships in the
extension, the code that was adapted from other projects, and test-only code, each with its
license. Take code only from MIT, BSD or Apache-2.0 sources; the one exception is below.

## Vendored code (shipped in the extension)

- `vendor/mediabunny.js`: [Mediabunny](https://github.com/Vanilagy/mediabunny) **1.66.7** by
  Vanilagy and contributors, Mozilla Public License 2.0 (https://mozilla.org/MPL/2.0/). Copied
  unchanged from the npm package (`package/dist/bundles/mediabunny.mjs` in `mediabunny-1.66.7.tgz`).
  The file keeps its MPL-2.0 header.

  SHA-256 `58ab7de88ba7ef8650dff2b30873dc66af8dddaad50ba82d8c07ece8e2ed7d18`

  Shuttle uses it to tidy a recording after Stop (remux), to cut trimmed parts out of a video
  (decode, re-time, encode, write the file), and to make the poster frame and the waveform.
- `vendor/mediabunny.d.ts`: the type definitions from the same package
  (`package/dist/mediabunny.d.ts`), unchanged, same license. Used only by `npm run typecheck`; the
  package script ships `vendor/*.js` only.

  SHA-256 `09ccfad66ce5268b83391da12b3760857e5d9355e097cf2ec1c9a18656e970ce`

Both hashes are in `vendor/CHECKSUMS`, and `npm run policy` fails when a file in `vendor/` differs
from them. Mediabunny is the one exception to "MIT, BSD or Apache-2.0 only": MPL-2.0 is file-level
copyleft, so it covers these files and changes to them (there are none), not the rest of Shuttle.

## Adapted code

- The policy check, the package script, the CI and release workflows and the test harness were
  adapted from Spool (MIT, same author).
- The design system (`src/ui/tokens.css`, `src/ui/base.css`) is shared with Thimble and Spool
  (MIT, same author).

## References studied

None are recorded. Add a project here when its ideas, not its code, shaped a part of Shuttle.

## Test-only code (not shipped)

- `e2e/vendor/axe.min.js`: [axe-core](https://github.com/dequelabs/axe-core) **4.10.2** by Deque
  Systems, Mozilla Public License 2.0 (license text in `e2e/vendor/axe-core-LICENSE`). Used only
  by the accessibility end-to-end tests. It is never part of the extension package.
