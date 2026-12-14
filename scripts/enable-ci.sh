#!/usr/bin/env bash
# Turns CI on: moves ci/workflows back to .github/workflows, commits "ci: enable workflows",
# pushes the branch ci/enable-workflows and opens a pull request into main.
#
# Why this is a script and not a plain push: GitHub refuses to push files under .github/workflows
# unless the login that pushes has the "workflow" permission. See ci/README.md.
#
# Usage:
#   gh auth refresh -s workflow     (once; opens a browser)
#   bash scripts/enable-ci.sh
#
# It refuses to run when the token lacks the workflow scope, when there is nothing parked, or when
# the working tree has changes. It never merges the pull request.

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

BRANCH="ci/enable-workflows"

fail() { echo "enable-ci: $*" >&2; exit 1; }

command -v gh > /dev/null || fail "the GitHub CLI (gh) is not installed."
command -v git > /dev/null || fail "git is not installed."

[ -d ci/workflows ] || fail "ci/workflows does not exist. Nothing is parked, so CI may already be on."
[ ! -e .github/workflows ] || fail ".github/workflows already exists. Remove it or merge it by hand first."

# gh prints the scopes of a classic token, for example: Token scopes: 'repo', 'workflow'.
status="$(gh auth status 2>&1)" || fail "gh is not logged in. Run: gh auth login"
if ! printf '%s\n' "$status" | grep -iE "token scopes" | grep -qE "[' ,]workflow[' ,]|[' ,]workflow$"; then
  echo "$status" >&2
  fail "the GitHub token has no 'workflow' scope, so GitHub would reject the push. Run: gh auth refresh -s workflow   (it opens a browser), then run this script again."
fi

[ -z "$(git status --porcelain)" ] || fail "the working tree has changes. Commit or stash them first."
git show-ref --verify --quiet "refs/heads/$BRANCH" && fail "the branch $BRANCH already exists locally. Delete it or use it by hand."

start="$(git rev-parse --abbrev-ref HEAD)"
[ "$start" = "main" ] || fail "run this from the main branch (you are on $start)."

git switch -c "$BRANCH"

mkdir -p .github
git mv ci/workflows .github/workflows
# ci/README.md only explains the parked state, so it goes away with it.
git rm -q ci/README.md

# Put the CI status badge in the README, under the release badge.
if ! grep -q "actions/workflows/ci.yml" README.md; then
  repo="$(gh repo view --json nameWithOwner --jq .nameWithOwner)"
  sed -i "/img.shields.io\/github\/v\/release/a\\
  <a href=\"https://github.com/$repo/actions/workflows/ci.yml\"><img src=\"https://github.com/$repo/actions/workflows/ci.yml/badge.svg?branch=main\" alt=\"CI status\"></a>" README.md
  git add README.md
fi

git commit -q -m "ci: enable workflows"
git push -u origin "$BRANCH"

gh pr create --base main --head "$BRANCH" \
  --title "ci: enable workflows" \
  --body "Moves the CI and release workflows from ci/workflows to .github/workflows, now that the pushing login has the workflow permission. Removes ci/README.md and puts the CI badge in the README.

After this merges: wait for the first green CI result on main, run scripts/repo-settings.sh rulesets, then scripts/repo-settings.sh verify. Delete the \"Until CI is enabled\" section of docs/guides/releasing.md."

git switch "$start"
echo "Done. Review and merge the pull request when its CI result is green."
