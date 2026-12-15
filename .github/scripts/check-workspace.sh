#!/usr/bin/env bash
set -euo pipefail

if [[ $GITHUB_EVENT_NAME == push && -n $BASE_REF && -z ${VALIDATED_BASE:-} ]]; then
  echo "::error::Missing validated main history. Rerun failed jobs after restoring Actions access." >&2
  exit 1
fi

cargo xtask check ${BASE_REF:+--base "$BASE_REF"}
# Check the complete PR diff, including tests committed before the latest push.
# New proofs describe this merge. Existing tests keep the two trees they were written for.
if [[ $GITHUB_EVENT_NAME == pull_request || $GITHUB_EVENT_NAME == merge_group ]]; then
  dir=crates/store/migrations
  targets=$(git diff --no-renames --name-only --diff-filter=AM "$BASE_REF"...HEAD -- 'crates/store/tests/repair_*.rs')
  if [[ -n $targets ]]; then
    fork=$(git merge-base "$BASE_REF" HEAD)
    current=$(git rev-parse "HEAD:$dir")
    history=$(git rev-list --first-parent "$fork" -- "$dir")
    while read -r target; do
      if [[ ! $target =~ ^crates/store/tests/repair_([0-9a-f]{40})_([0-9a-f]{40})\.rs$ ]]; then
        echo "::error::Invalid repair target $target. See docs/testing.md#conflicting-migrations."
        exit 1
      fi
      before=${BASH_REMATCH[1]} after=${BASH_REMATCH[2]}
      pending='' repaired=''
      if ! git cat-file -e "$fork:$target" 2>/dev/null; then
        [[ $after == "$current" ]] || { echo "::error::$target must name $current"; exit 1; }
        repaired=HEAD
      fi
      while read -r tip; do
        tree=$(git rev-parse "$tip:$dir")
        if [[ -z $repaired && $tree == "$after" ]]; then
          repaired=$tip
        elif [[ -n $repaired && $tree == "$before" ]]; then
          pending=$tip
          break
        fi
      done <<< "$history"
      if [[ -z $pending ]]; then
        echo "::error::No matching main migration history for $target."
        exit 1
      fi
      cargo xtask verify-repair "$pending" "$repaired"
    done <<< "$targets"
  fi
fi
[[ -n ${VALIDATED_BASE:-} && $VALIDATED_BASE != "$BASE_REF" ]] || exit 0

# A migration first published in an unchecked push must still match that
# version at HEAD. The full check already covers the push event's base.
commits=$(git rev-list --reverse --first-parent "$VALIDATED_BASE"..HEAD)
while read -r commit; do
  parent=$(git rev-parse "$commit^")
  if [[ $parent == "$BASE_REF" ]]; then continue; fi
  if [[ $parent == "$VALIDATED_BASE" ]]; then
    cargo xtask check --base "$parent" --only migrations --only parse-versions --only lines
  else
    # Only an intervening, unverified tip can require dual-history replay.
    if ! cargo xtask pending-migrations "$parent"; then
      echo "::error::Migration conflict with main at $parent. See docs/testing.md#conflicting-migrations." >&2
      exit 1
    fi
    cargo xtask check --base "$parent" --only parse-versions --only lines
  fi
done <<< "$commits"
