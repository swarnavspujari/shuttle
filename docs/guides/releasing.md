# Releasing Shuttle

This guide is for the maintainer. A release is a tag. Pushing `vX.Y.Z` on a commit of `main`
builds the zip, writes the notes, publishes a GitHub release and, when enabled, uploads the zip to
the Chrome Web Store. Everything between the tag and the release is automatic.

## Until CI is enabled

The release and CI workflows are parked in `ci/workflows/` (see [ci/README.md](../../ci/README.md)),
because the owner's GitHub login lacks the `workflow` permission, so workflow files cannot be
pushed yet. No workflow builds or publishes a release. Release by hand from the tagged commit. The
result is the same zip with the same SHA-256, but with no GitHub build attestation: that starts
once CI is on, and `gh attestation verify` does not work for a hand-made release.

1. Do steps 1 to 3 of "Make a release" below, then run `npm run check`, `npm run test:e2e` and,
   in `server/`, `npm test`. Commit, and push `main`.
2. Tag the commit and push the tag: `git tag vX.Y.Z`, then `git push origin vX.Y.Z`. (The tag
   ruleset is not applied while CI is parked, so nothing stops a wrong tag from being moved.
   Check twice.)
3. Build the zip from that tag: `git checkout vX.Y.Z`, then `node scripts/package.mjs`. It writes
   `dist/shuttle-X.Y.Z.zip`, `dist/shuttle-X.Y.Z.zip.sha256` and `dist/shuttle.zip`, and prints the
   SHA-256. Run it twice: the hash must not change.
4. Write the release notes, `dist/RELEASE_NOTES-X.Y.Z.md`: run
   `node .github/scripts/release-notes.mjs X.Y.Z --repo swarnavspujari/shuttle --zip shuttle-X.Y.Z.zip --sha256 <hash> --out dist/RELEASE_NOTES-X.Y.Z.md`,
   then delete the "Build proof" line and the sentence about `gh attestation verify`, and say that
   the zip was built locally from the tagged commit and how to rebuild it and compare the hash.
5. Publish as a draft first, then publish it. Immutable releases cannot take an asset after they
   are published:

   ```text
   gh release create vX.Y.Z dist/shuttle-X.Y.Z.zip dist/shuttle-X.Y.Z.zip.sha256 dist/shuttle.zip --draft --verify-tag --title "Shuttle X.Y.Z" --notes-file dist/RELEASE_NOTES-X.Y.Z.md
   gh release edit vX.Y.Z --draft=false
   ```

6. Verify with "Verify the release" below, but skip `gh attestation verify`. Check the hash, the
   three asset names and the direct download link.

The server is not part of the release. People update it with `git pull` and `npm run update`
(see [update.md](update.md#update-your-server)), so push `main` before you publish the release.

## One-time repository setup

Do this before the first tag.

1. Create the repository `swarnavspujari/shuttle` on GitHub and push `main`. With CI parked
   (`ci/workflows` exists), steps 4 to 6 wait until CI is on: `scripts/repo-settings.sh rulesets`
   refuses until then.
2. Log in with the GitHub CLI as a repository admin: `gh auth login`.
3. Apply the base settings: `scripts/repo-settings.sh base`. It sets the description and topics,
   squash-only merges, GitHub-owned actions only with full-hash pinning, a read-only default token,
   secret scanning with push protection, private vulnerability reporting, immutable releases and
   the `E2E_WORKERS` variable.
4. Wait for the first green **CI result** check on `main`.
5. Apply the rulesets: `scripts/repo-settings.sh rulesets`. The `main` ruleset requires a pull
   request, squash merges and a passing **CI result**, and it blocks force pushes and deletion. The
   `release tags` ruleset lets only repository admins create, move or delete a `v*` tag. Applying
   it earlier would block the first push.
6. Check everything: `scripts/repo-settings.sh verify`.

Immutable releases and the tag ruleset must exist before the first tag. An immutable release keeps
its assets and tag after publication, so nobody can replace the zip afterwards.

**The stable-name asset must exist before the tag.** Every release has three assets:
`shuttle-X.Y.Z.zip`, `shuttle-X.Y.Z.zip.sha256` and `shuttle.zip`, a byte-identical copy of the first.
The README and the install and update guides link to `https://github.com/swarnavspujari/shuttle/releases/latest/download/shuttle.zip`, which resolves to the
`shuttle.zip` of the newest release. An immutable release cannot get an asset after it is
published, so a tag whose workflow did not upload `shuttle.zip` can only be fixed by the next
version. Check that the workflow uploads it (see "Dry run") before you push the first tag.

## Make a release

1. **Choose the version** `X.Y.Z`, following [Semantic Versioning](https://semver.org/).
2. **Set the version in two files.** `manifest.json` and `package.json` must match. Run
   `npm version X.Y.Z --no-git-tag-version` for `package.json` and `package-lock.json`, and edit
   `manifest.json` by hand. `npm run package` and the release workflow both fail when they differ.
3. **Write the changelog section.** Add `## [X.Y.Z] - YYYY-MM-DD` at the top of `CHANGELOG.md`,
   below the intro. Write it for users first, then the technical detail. The release workflow
   copies this section into the release notes, and it fails when the section is missing, empty or
   marked Unreleased. Do not write notes from commit messages.
4. **Check locally.** Run `npm run check` and `npm run package`. The script prints the file count
   and the SHA-256 of the zip.
5. **Merge through a pull request.** The pull request title becomes the squash commit, so write it
   as a Conventional Commit, for example `chore(release): X.Y.Z`. Merge when **CI result** is green.
6. **Tag the merge commit** on `main`, and push the tag:

   ```text
   git switch main && git pull
   git tag vX.Y.Z
   git push origin vX.Y.Z
   ```

   Only repository admins can push a `v*` tag.
7. **Watch the workflow.** Run `gh run watch`, or open the **Release** run under Actions.
8. **Verify the release** (below), including the direct download link.

### Dry run

Open Actions, choose **Release**, click **Run workflow** on a branch. A dry run builds the zip
twice and compares them, checks the changelog section, shows the release notes in the job summary
and keeps the zip as a workflow artifact for seven days. It skips the tag and CI checks and
publishes nothing. The artifact `shuttle-release` must list four files: `shuttle-X.Y.Z.zip`,
`shuttle-X.Y.Z.zip.sha256`, `shuttle.zip` and `RELEASE_NOTES.md`.

## What the release workflow does

`ci/workflows/release.yml` (`.github/workflows/release.yml` once CI is on) has three jobs. This
section describes it as it works once it is on.

**build** (read-only):

1. Checks that `manifest.json` and `package.json` have the same version.
2. For a tag push: checks that the tag is `vMAJOR.MINOR.PATCH`, equals `v<version>`, points to a
   commit in the history of `main`, and has a successful **CI result** check run from GitHub
   Actions. It fails otherwise, so wait for CI before you tag.
3. Builds the zip twice with `scripts/package.mjs`, which uses Node built-ins only, and fails if
   the two differ.
4. Copies the zip to `shuttle.zip`, the stable-name asset.
5. Writes the release notes with `.github/scripts/release-notes.mjs`.
6. Uploads the zip, its `.sha256` file, `shuttle.zip` and the notes as one artifact.

**publish** (write access, no checkout, no npm):

1. Downloads the artifact and checks that it holds exactly the four expected files, that the
   hashes match, and that `shuttle.zip` and `shuttle-X.Y.Z.zip` are byte-identical (`cmp`).
2. Attests the zip with GitHub's build provenance, which ties it to this workflow, commit and tag.
   An attestation is by digest, and `shuttle.zip` has the same digest, so it is covered.
3. Creates the release as a draft, uploads the three assets, then publishes it. Immutable releases
   need that order.
4. Runs `gh release verify`. It warns, and does not fail, when immutable releases are off.

**store** (optional): uploads the same zip to the Chrome Web Store. It runs only for a tag push,
only after **publish** succeeded, and only when the repository variable `CWS_ENABLED` is `true`.
A store failure never blocks the GitHub release. The job has not been run against the real store.
Its setup is in the comment above the job in `release.yml`.

### Release notes

`release-notes.mjs` joins the changelog section with `.github/RELEASE_TEMPLATE.md`. The template
fields are `{{notes}}`, `{{version}}`, `{{tag}}`, `{{repo}}`, `{{zip}}`, `{{sha256}}`,
`{{permissions}}` and `{{compare}}`. A field that the script does not know fails the build.

The permissions line compares `manifest.json` at the tag with the manifest at the previous
`vX.Y.Z` tag. If the permissions changed, it says so in bold. An unpacked extension does not ask
users to approve a new permission, so the notes must. For the first release there is no previous
tag, so the line only lists the permissions.

## Verify the release

1. Open the release page. It lists `shuttle-X.Y.Z.zip`, `shuttle-X.Y.Z.zip.sha256`, `shuttle.zip` and
   the notes.
2. Download both versioned files into one folder and check the hash. On Mac and Linux, run
   `shasum -a 256 -c shuttle-X.Y.Z.zip.sha256`. On Windows, run
   `Get-FileHash .\shuttle-X.Y.Z.zip -Algorithm SHA256` and compare it with the text of the
   `.sha256` file.
3. Verify the provenance and the release:

   ```text
   gh attestation verify shuttle-X.Y.Z.zip --repo swarnavspujari/shuttle
   gh release verify vX.Y.Z --repo swarnavspujari/shuttle
   gh release verify-asset vX.Y.Z shuttle-X.Y.Z.zip --repo swarnavspujari/shuttle
   gh release verify-asset vX.Y.Z shuttle.zip --repo swarnavspujari/shuttle
   ```

4. **Check the direct link.** The link resolves to the newest published release, so do this right
   after the release. Run `gh release view vX.Y.Z --repo swarnavspujari/shuttle --json assets
   --jq '.assets[].name'`: it must print the three asset names. Then download the link:

   ```text
   curl -L -o shuttle-latest.zip https://github.com/swarnavspujari/shuttle/releases/latest/download/shuttle.zip
   shasum -a 256 shuttle-latest.zip shuttle-X.Y.Z.zip
   gh attestation verify shuttle-latest.zip --repo swarnavspujari/shuttle
   ```

   Both hashes must be equal. On Windows, use `Get-FileHash` on each file.
5. Install the zip in a fresh browser profile and check that the extension loads.

To rebuild the zip yourself, run `git checkout vX.Y.Z` and `node scripts/package.mjs`. The bytes
match when you use the same Node.js major version as the release workflow, which reads `.nvmrc`. A
different version can compress differently.

## When a release fails

- **The build job fails.** No release exists. Read the message, fix the cause on `main` through a
  pull request, and tag again. A failed tag has to be deleted first, which only an admin can do:
  `git push origin :refs/tags/vX.Y.Z` and `git tag -d vX.Y.Z`. Delete a tag only when no release
  was published from it.
- **A published release has a defect.** Do not replace its files. Immutable releases forbid it.
  Fix on `main`, and release the next patch version.
- **The publish job fails after the draft exists.** Delete the draft release in the GitHub UI,
  fix the cause, and re-run the workflow or tag again.
- **The notes script fails.** `CHANGELOG.md` has no section for the version, the section is empty,
  it is marked Unreleased, or the template has an unknown field.

## Repository variables

| Name | Where | Purpose |
|---|---|---|
| `E2E_WORKERS` | Repository variable | Browsers per end-to-end job. The default is 3. |
| `CWS_ENABLED` | Repository variable | Turns on the store job when it is `true`. Never set by the settings script. |
| `CWS_PUBLISHER_ID`, `CWS_EXTENSION_ID` | Repository variables | Identify the store item. |
| `CWS_PUBLISH_TYPE` | Repository variable | `STAGED_PUBLISH` (default) or `DEFAULT_PUBLISH`. |
| `CWS_SERVICE_ACCOUNT_KEY` | Secret of the `chrome-web-store` environment | The service account key. |

The server in `server/` is deployed with wrangler and is not part of this release flow. Its own deploy steps go in `server/README.md`.
