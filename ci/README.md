# Parked CI workflows

`ci/workflows/` holds the CI and release workflows (`ci.yml`, `release.yml`). They are not in
`.github/workflows/` yet, so GitHub does not run them.

## Why they are parked

GitHub refuses to accept a push that adds or changes a file under `.github/workflows/` unless the
login that pushes has the `workflow` permission. The owner's GitHub login on this machine does not
have it, and giving it that permission needs a browser. Until that is done, the workflows sit here
and everything else is published as usual.

While they are parked:

- No checks run on GitHub. Run `npm run check` before every commit, and `npm run test:e2e` before
  you push a change to `src/`. For a change to `server/`, also run `npm test` in `server/`.
- The `main` ruleset (which requires the check **CI result**) must not be applied, because that
  check could never pass. `scripts/repo-settings.sh rulesets` refuses while this folder exists.
- Releases are built and published by hand, with no build attestation. See "Until CI is enabled"
  in [docs/guides/releasing.md](../docs/guides/releasing.md).

## Turn CI on later

1. Give the login the permission. This opens a browser, so do it at the PC:

   ```text
   gh auth refresh -s workflow
   ```

2. From the repository root, on a clean `main`, run:

   ```text
   bash scripts/enable-ci.sh
   ```

   The script checks that `gh auth status` lists the `workflow` scope, and stops with a message if
   not. Then it moves `ci/workflows` to `.github/workflows`, removes this file, puts the CI badge
   in the README, commits "ci: enable workflows", pushes the branch `ci/enable-workflows` and
   opens a pull request with `gh pr create`.

3. Wait for the **CI result** check on that pull request. Merge it when it is green.
4. Apply the rulesets and check them:

   ```text
   scripts/repo-settings.sh rulesets
   scripts/repo-settings.sh verify
   ```

5. Delete the "Until CI is enabled" section from `docs/guides/releasing.md`, and change the
   "CI is parked" notes in `docs/development.md`, `CONTRIBUTING.md` and `playwright.config.js`
   back to normal.

`.github/actionlint.yaml` and `.github/dependabot.yml` stay in `.github/`. They apply to the
workflows as soon as these are back.
