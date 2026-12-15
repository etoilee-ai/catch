#!/usr/bin/env bash
set -euo pipefail

finder=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/find-verified-pr-run.sh
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
mkdir "$scratch/bin"
git init -q "$scratch/repo"
cd "$scratch/repo"
git config user.name "CI reuse tests"
git config user.email "ci-reuse@example.invalid"

commit_file() {
  printf '%s\n' "$2" > "$1"
  git add -- "$1"
  git commit -qm "$2"
}

commit_file README.md base
export BASE_REF
BASE_REF=$(git rev-parse HEAD)
commit_file README.md merged
export GITHUB_SHA
GITHUB_SHA=$(git rev-parse HEAD)
tree=$(git rev-parse 'HEAD^{tree}')
head=1111111111111111111111111111111111111111
tested=2222222222222222222222222222222222222222

export GITHUB_EVENT_NAME=push GITHUB_REF=refs/heads/main GITHUB_REPOSITORY=test/repo
export MACOS_PACKAGE_SMOKE=false
export PATH="$scratch/bin:$PATH" CI_FIXTURES="$scratch"
cat > "$scratch/bin/gh" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
[[ $1 == api ]]
case "$2" in
  "repos/test/repo/commits/$GITHUB_SHA/pulls") file=pulls ;;
  'repos/test/repo/actions/workflows/ci.yml/runs?event=pull_request&head_sha=1111111111111111111111111111111111111111&status=success&per_page=5') file=runs ;;
  'repos/test/repo/actions/runs/42/attempts/2/jobs?per_page=100') file=jobs ;;
  repos/test/repo/git/commits/2222222222222222222222222222222222222222) file=commit ;;
  *) echo "Unexpected request: $2" >&2; exit 1 ;;
esac
[[ -f $CI_FIXTURES/$file ]] || exit 1
cat "$CI_FIXTURES/$file"
EOF
chmod +x "$scratch/bin/gh"
cat > "$scratch/pulls" <<EOF
[{"number":7,"merge_commit_sha":"$GITHUB_SHA","merged_at":"2026-11-25T00:00:00Z",
"head":{"sha":"$head","repo":{"full_name":"test/repo"}},
"base":{"ref":"main","repo":{"full_name":"test/repo"}}}]
EOF
cat > "$scratch/runs" <<EOF
{"workflow_runs":[{"id":42,"run_attempt":2,"path":".github/workflows/ci.yml",
"event":"pull_request","head_sha":"$head","head_repository":{"full_name":"test/repo"},
"status":"completed","conclusion":"success"}]}
EOF
cat > "$scratch/jobs" <<EOF
{"jobs":[{"name":"CI ok","conclusion":"success",
"steps":[{"name":"Verified macOS and browser PR #7 (package smoke: false) merge $tested","conclusion":"success"}]}]}
EOF
cat > "$scratch/commit" <<EOF
{"sha":"$tested","tree":{"sha":"$tree"},"parents":[{"sha":"$BASE_REF"},{"sha":"$head"}]}
EOF

expect_fallback() {
  local reason=$1
  local result
  if result=$(bash "$finder") || [[ -n $result ]]; then
    echo "Expected full CI for $reason, got '$result'" >&2
    exit 1
  fi
}

check_fixture() {
  local file=$1 filter=$2
  cp "$scratch/$file" "$scratch/original"
  jq "$filter" "$scratch/original" > "$scratch/$file"
  expect_fallback "$filter"
  mv "$scratch/original" "$scratch/$file"
}

[[ $(bash "$finder") == macos=42 ]]
MACOS_PACKAGE_SMOKE=true expect_fallback "PR omitted the required package smoke"
MACOS_PACKAGE_SMOKE='' expect_fallback "missing package smoke selection"
check_fixture jobs '.jobs[0].steps[0].name |= sub(" [(]package smoke: false[)]"; "")'
cp "$scratch/jobs" "$scratch/light-jobs"
jq '.jobs[0].steps[0].name |= sub("package smoke: false"; "package smoke: true")' \
  "$scratch/light-jobs" > "$scratch/jobs"
[[ $(MACOS_PACKAGE_SMOKE=true bash "$finder") == macos=42 ]]
mv "$scratch/light-jobs" "$scratch/jobs"

# A reviewed recording may be the only reusable check. Other modes cannot cover it.
cp "$scratch/jobs" "$scratch/native"
jq --arg tested "$tested" '.jobs[0].steps[0].name = "Verified reviewed agent formats PR #7 merge \($tested)"' \
  "$scratch/native" > "$scratch/jobs"
[[ $(bash "$finder") == formats=42 ]]
check_fixture jobs '.jobs[0].steps[0].name |= sub("reviewed"; "latest")'
check_fixture jobs '.jobs[0].steps[0].conclusion = "skipped"'
check_fixture jobs '.jobs[0].steps += .jobs[0].steps'
check_fixture commit '.tree.sha = "different"'
jq -s '.[0].jobs[0].steps += .[1].jobs[0].steps | .[0]' "$scratch/jobs" "$scratch/native" > "$scratch/both"
cp "$scratch/both" "$scratch/jobs"
[[ $(bash "$finder" | sort) == $'formats=42\nmacos=42' ]]
check_fixture jobs '.jobs[0].steps[0].name |= sub("2222$"; "3333")'
mv "$scratch/native" "$scratch/jobs"

# A UI-only run can cover Chromium without WebKit or native tests. All selected
# markers must be successful, unambiguous and refer to the same synthetic merge.
cp "$scratch/jobs" "$scratch/macos-jobs"
jq --arg tested "$tested" '.jobs[0].steps[0].name = "Verified UI and Chromium PR #7 merge \($tested)"' \
  "$scratch/macos-jobs" > "$scratch/jobs"
[[ $(bash "$finder") == ui=42 ]]
check_fixture jobs '.jobs[0].steps[0].conclusion = "skipped"'
check_fixture jobs '.jobs[0].steps += .jobs[0].steps'
check_fixture jobs '.jobs += .jobs'
check_fixture jobs '.jobs[0].conclusion = "failure"'
check_fixture commit '.parents[0].sha = "stale"'
jq --arg tested "$tested" '.jobs[0].steps += [{"name":"Verified WebKit PR #7 merge \($tested)","conclusion":"success"}]' \
  "$scratch/jobs" > "$scratch/updated"
mv "$scratch/updated" "$scratch/jobs"
[[ $(bash "$finder" | sort) == $'ui=42\nwebkit=42' ]]
check_fixture jobs '.jobs[0].steps[1].name |= sub("2222$"; "3333")'
jq '.jobs[0].steps[1].conclusion = "skipped"' "$scratch/jobs" > "$scratch/updated"
mv "$scratch/updated" "$scratch/jobs"
[[ $(bash "$finder") == ui=42 ]]

# Updating Playwright should refresh main's Chromium disk without losing native reuse.
jq -s '.[0].jobs[0].steps += .[1].jobs[0].steps | .[0]' "$scratch/jobs" "$scratch/macos-jobs" > "$scratch/combined"
cp "$scratch/combined" "$scratch/jobs"
[[ $(bash "$finder" | sort) == $'macos=42\nui=42' ]]
mv "$scratch/macos-jobs" "$scratch/jobs"

check_fixture pulls '. += .'
check_fixture pulls '.[0].head.repo.full_name = "fork/repo"'
check_fixture runs '.workflow_runs[0].conclusion = "cancelled"'
check_fixture jobs '.jobs[0].steps = []'
check_fixture jobs '.jobs[0].steps[0].name |= sub("#7"; "#8")'
check_fixture jobs '.jobs[0].steps[0].conclusion = "skipped"'
check_fixture commit '.tree.sha = "different"'
check_fixture commit '.parents[0].sha = "stale"'
check_fixture commit '.parents[1].sha = "different"'
mv "$scratch/runs" "$scratch/missing-runs"
expect_fallback "API errors"
mv "$scratch/missing-runs" "$scratch/runs"
GITHUB_EVENT_NAME=merge_group expect_fallback "merge groups"

# Keep all API evidence valid so these cases fail only at the local push guards.
refresh_merge() {
  BASE_REF=$1
  GITHUB_SHA=$(git rev-parse HEAD)
  tree=$(git rev-parse 'HEAD^{tree}')
  jq --arg sha "$GITHUB_SHA" '.[0].merge_commit_sha = $sha' "$scratch/pulls" > "$scratch/updated"
  mv "$scratch/updated" "$scratch/pulls"
  jq --arg tree "$tree" --arg base "$BASE_REF" '.tree.sha = $tree | .parents[0].sha = $base' \
    "$scratch/commit" > "$scratch/updated"
  mv "$scratch/updated" "$scratch/commit"
}

first_merge=$GITHUB_SHA
mkdir .github
commit_file .github/ci changed-workflow
refresh_merge "$first_merge"
expect_fallback "workflow changes"
commit_file Cargo.toml changed-manifest
refresh_merge "$(git rev-parse HEAD^)"
expect_fallback "Rust dependency changes"
cp "$scratch/combined" "$scratch/jobs"
commit_file pnpm-lock.yaml changed-browser
refresh_merge "$(git rev-parse HEAD^)"
[[ $(bash "$finder") == macos=42 ]]
commit_file README.md "first ordinary change"
before_two_pushes=$(git rev-parse HEAD^)
commit_file README.md "second ordinary change"
refresh_merge "$before_two_pushes"
expect_fallback "multiple commits in one push"
