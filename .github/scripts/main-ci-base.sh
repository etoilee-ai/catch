#!/usr/bin/env bash
set -euo pipefail

# A newer push can displace a queued run. Measure from a successful first-parent
# ancestor so all outstanding paths participate in selection, even after a red main.
[[ $GITHUB_EVENT_NAME == push && $GITHUB_REF == refs/heads/main ]]
if [[ -z $BASE_REF ]]; then
  # An unrelated placeholder tip cannot be the baseline for a new root.
  if [[ $(git rev-parse --is-shallow-repository) == false && $(git rev-list --parents -n 1 HEAD) == "$GITHUB_SHA" ]]; then
    exit 0
  fi
  echo "::error::Missing baseline for a non-root push. See docs/testing.md#missing-main-history." >&2
  exit 2
fi
[[ $BASE_REF =~ ^[0-9a-f]{40}$ && $(git rev-parse HEAD) == "$GITHUB_SHA" ]]
git merge-base --is-ancestor "$BASE_REF" HEAD
parents=$(git rev-list --first-parent "$BASE_REF")
endpoint="repos/$GITHUB_REPOSITORY/actions/workflows/ci.yml/runs?event=push&branch=main&status=success&per_page=100"
# A rerun can be older than every result on the first page. Filtered searches
# return at most 1,000 runs. Transport and schema failures must reach the caller.
for page in {1..10}; do
  runs=$(gh api "$endpoint&page=$page")
  count=$(jq -er '.workflow_runs | select(type=="array") | length' <<< "$runs")
  successful=$(jq -r '.workflow_runs[] |
    select(.event == "push" and .head_branch == "main" and .status == "completed" and
           .conclusion == "success" and .path == ".github/workflows/ci.yml") |
    .head_sha | select(test("^[0-9a-f]{40}$"))' <<< "$runs")
  if [[ -n $successful ]] && base=$(grep -Fxf <(printf '%s\n' "$successful") <<< "$parents" | sed -n '1p'); then
    echo "$base"
    exit 0
  fi
  if (( count < 100 )); then break; fi
done

# A new repository has its own history. Only replay from a verified main
# push on this lineage when Actions no longer retains its successful runs.
checkpoint=${CATCH_CI_CHECKPOINT:-}
if [[ ! $checkpoint =~ ^[0-9a-f]{40}$ ]] || ! grep -Fxq "$checkpoint" <<< "$parents"; then
  echo "::error::No verified ancestor. See docs/testing.md#missing-main-history." >&2
  exit 2
fi
echo "::notice::No retained main run found. Checking all changes since $checkpoint." >&2
echo "$checkpoint"
