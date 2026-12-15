#!/usr/bin/env bash
set -euo pipefail

# A missing or ambiguous result leaves the push on the full matrix.
[[ ${GITHUB_EVENT_NAME:-} == push && ${GITHUB_REF:-} == refs/heads/main && -n ${BASE_REF:-} ]] || exit 1
[[ ${MACOS_PACKAGE_SMOKE:-} =~ ^(true|false)$ ]] || exit 1
[[ $(git rev-list --parents -n 1 HEAD) == "$GITHUB_SHA $BASE_REF" ]] || exit 1
tree=$(git rev-parse 'HEAD^{tree}')

# Workflow changes need a fresh run. Changes to Rust inputs also refresh the native caches on main.
git diff --quiet "$BASE_REF" "$GITHUB_SHA" -- \
  .github/ .cargo/ rust-toolchain.toml Cargo.lock ':(glob)**/Cargo.toml' || exit 1

# Only main writes the Chromium disk. Refresh it when the installed browser can change.
reuse_ui=false
if git diff --quiet "$BASE_REF" "$GITHUB_SHA" -- \
  pnpm-lock.yaml pnpm-workspace.yaml .npmrc .pnpmfile.cjs ':(glob)**/package.json'; then
  reuse_ui=true
fi

repo="repos/$GITHUB_REPOSITORY"
pulls=$(gh api "$repo/commits/$GITHUB_SHA/pulls") || exit 1
pull=$(jq -er --arg sha "$GITHUB_SHA" --arg repo "$GITHUB_REPOSITORY" '
  [.[] | select(.merge_commit_sha == $sha and .merged_at != null and .base.ref == "main"
      and .base.repo.full_name == $repo and .head.repo.full_name == $repo)
    | select((.number | type) == "number" and (.head.sha | test("^[0-9a-f]{40}$")))]
  | select(length == 1) | .[] | [.number, .head.sha] | @tsv
' <<< "$pulls") || exit 1
read -r number head <<< "$pull"

runs=$(gh api "$repo/actions/workflows/ci.yml/runs?event=pull_request&head_sha=$head&status=success&per_page=5") || exit 1
candidates=$(jq -er --arg head "$head" --arg repo "$GITHUB_REPOSITORY" '
  .workflow_runs[] | select(.path == ".github/workflows/ci.yml" and .event == "pull_request"
    and .head_sha == $head and .head_repository.full_name == $repo
    and .status == "completed" and .conclusion == "success")
  | select((.id | type) == "number" and (.run_attempt | type) == "number")
  | [.id, .run_attempt] | @tsv
' <<< "$runs") || exit 1

while read -r run attempt; do
  jobs=$(gh api "$repo/actions/runs/$run/attempts/$attempt/jobs?per_page=100") || exit 1
  # Read independent markers in one API pass. Only a single checkout can back a run.
  markers=$(jq -er --arg pr "$number" --arg smoke "$MACOS_PACKAGE_SMOKE" --argjson ui "$reuse_ui" '
    ({
      macos: "Verified macOS and browser PR #\($pr) (package smoke: \($smoke)) merge ",
      formats: "Verified reviewed agent formats PR #\($pr) merge ",
      webkit: "Verified WebKit PR #\($pr) merge ",
      ui: "Verified UI and Chromium PR #\($pr) merge "
    } | if $ui then . else del(.ui) end | to_entries) as $prefixes |
    [.jobs[] | select(.name == "CI ok" and .conclusion == "success")] | select(length == 1)
    | [.[0].steps[] | select(.conclusion == "success") | .name as $name
      | $prefixes[] | .value as $prefix | select($name | startswith($prefix))
      | {check: .key, sha: ($name | ltrimstr($prefix))}]
    | select(length > 0 and length == (unique_by(.check) | length))
    | select((map(.sha) | unique | length) == 1 and (.[0].sha | test("^[0-9a-f]{40}$")))
    | [.[0].sha, .[].check] | @tsv
  ' <<< "$jobs") || continue
  read -ra fields <<< "$markers"
  tested=${fields[0]}

  # GitHub's synthetic PR merge must include the exact base and head of this squash.
  commit=$(gh api "$repo/git/commits/$tested") || exit 1
  if jq -e --arg tested "$tested" --arg tree "$tree" --arg base "$BASE_REF" --arg head "$head" '
    .sha == $tested and .tree.sha == $tree and [.parents[].sha] == [$base, $head]
  ' <<< "$commit" > /dev/null; then
    for check in "${fields[@]:1}"; do
      printf '%s=%s\n' "$check" "$run"
    done
    exit 0
  fi
done <<< "$candidates"

exit 1
