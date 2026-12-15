#!/usr/bin/env bash
set -euo pipefail

workflow=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../workflows" && pwd)/ci.yml
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
# Execute the actual inline gate: it intentionally needs no checkout or PR-owned executable.
awk '
  /      - name: Require the selected checks to succeed/ { gate=1; next }
  gate && /        run: \|/ { body=1; next }
  body && /^          / { sub(/^          /, ""); print; next }
  body { exit }
' "$workflow" > "$scratch/gate.sh"
[[ -s $scratch/gate.sh ]]

export UI=false FORMATS=false MACOS=false FULL_WEBKIT=false MACOS_PACKAGE_SMOKE=false
export PACKAGE_SMOKE_RESULT='' VERIFIED_PR_RUN='' UI_VERIFIED='' WEBKIT_VERIFIED='' FORMATS_VERIFIED=''
export RESULTS PROFILE WEBSITE
baseline=$(jq -n '["changes", "repository", "check", "ui", "e2e-engine", "lint",
  "fixtures-secrets", "workflows"] | map({key: ., value: {result: "success"}}) | from_entries')
expect() {
  local expected=$1
  : > "$GITHUB_STEP_SUMMARY"
  if bash "$scratch/gate.sh" > "$scratch/log" 2>&1; then actual=pass; else actual=fail; fi
  if [[ $actual != "$expected" ]]; then
    printf 'profile=%s website=%s formats=%s: expected %s, got %s\n' "$PROFILE" "$WEBSITE" "$FORMATS" "$expected" "$actual"
    cat "$scratch/log"
    exit 1
  fi
}

# A failed browser shard must still fail the gate. Offer a targeted retry only on the first failure.
export GITHUB_STEP_SUMMARY="$scratch/summary" GITHUB_RUN_ID=1234 GITHUB_REPOSITORY=test/repo GITHUB_RUN_ATTEMPT=1
PROFILE=ui WEBSITE=false
RESULTS=$(jq '."e2e-engine".result = "failure"' <<< "$baseline")
expect fail
grep -Fxq 'gh run rerun 1234 --failed --repo test/repo' "$GITHUB_STEP_SUMMARY" || {
  echo 'Expected a failed-jobs retry command in the CI summary' >&2
  exit 1
}
GITHUB_RUN_ATTEMPT=2 expect fail
[[ ! -s $GITHUB_STEP_SUMMARY ]]
RESULTS=$(jq '.lint.result = "cancelled"' <<< "$RESULTS")
expect fail
[[ ! -s $GITHUB_STEP_SUMMARY ]]
RESULTS=$baseline
expect pass
[[ ! -s $GITHUB_STEP_SUMMARY ]]

check_selection() {
  local job=$1 selected=$2 result expected
  for result in success skipped failure cancelled missing; do
    RESULTS=$(jq --arg job "$job" --arg result "$result" '.[$job] = {result: $result}' <<< "$baseline")
    if [[ $result == missing ]]; then RESULTS=$baseline; fi
    expected=fail
    if [[ $result == success || ( $selected == false && ( $result == skipped || $result == missing ) ) ]]; then
      expected=pass
    fi
    expect "$expected"
  done
}

PROFILE=tools WEBSITE=false
RESULTS=$(jq '.repository.result = "skipped"' <<< "$baseline")
expect fail
for PROFILE in docs website tools ui linux full; do
  for WEBSITE in true false; do
    check_selection website "$WEBSITE"
  done
  for WEBSITE in '' invalid; do
    RESULTS=$baseline
    expect fail
  done
done

# A reused native run must never waive selected website checks.
PROFILE=full WEBSITE=true VERIFIED_PR_RUN=123
RESULTS=$(jq '. + {website: {result: "skipped"}}' <<< "$baseline")
expect fail

# Native reuse alone cannot cover reviewed recordings.
PROFILE=full WEBSITE=false
for FORMATS in true false; do
  check_selection agent-format "$FORMATS"
done
RESULTS=$baseline
FORMATS='' expect fail
FORMATS=invalid expect fail

# Only a main push with its own reviewed-format proof may skip a selected job.
condition=$(sed -n '/^  agent-format:/,/^  ci-ok:/s/^    if: //p' "$workflow")
[[ $condition == "needs.changes.outputs.formats == 'true' && needs.changes.outputs.verified-formats-run == ''" ]]
export GITHUB_EVENT_NAME=push GITHUB_REF=refs/heads/main
FORMATS=true FORMATS_VERIFIED=42 VERIFIED_PR_RUN=''
RESULTS=$(jq '.["agent-format"].result = "skipped"' <<< "$baseline")
expect pass
GITHUB_EVENT_NAME=pull_request expect fail
GITHUB_EVENT_NAME=merge_group expect fail
GITHUB_REF=refs/heads/other expect fail
FORMATS_VERIFIED=0 expect fail
FORMATS_VERIFIED=invalid expect fail
WEBSITE=true expect fail
RESULTS=$(jq '.["agent-format"].result = "failure"' <<< "$baseline")
expect fail
FORMATS=false FORMATS_VERIFIED=''

# Native tests are selected as a pair, independently of browser and package coverage.
PROFILE=full WEBSITE=false MACOS=true FULL_WEBKIT=true VERIFIED_PR_RUN=''
native=$(jq '. + {"core-tests": {result: "success"}, desktop: {result: "success"}}' <<< "$baseline")
RESULTS=$native
expect pass
for job in core-tests desktop; do
  RESULTS=$(jq --arg job "$job" '.[$job].result = "skipped"' <<< "$native")
  expect fail
done
RESULTS=$baseline
MACOS='' expect fail
MACOS=invalid expect fail
RESULTS=$(jq '. + {"windows-agents": {result: "success"}}' <<< "$native")
MACOS=false MACOS_PACKAGE_SMOKE=true PACKAGE_SMOKE_RESULT=success expect fail

# Full browser coverage remains required when both native macOS jobs are deliberately skipped.
PROFILE=full WEBSITE=false MACOS=false FULL_WEBKIT=true VERIFIED_PR_RUN=''
for result in success skipped failure cancelled missing; do
  RESULTS=$(jq --arg result "$result" '. + {
    "core-tests": {result: "skipped"}, desktop: {result: "skipped"},
    "e2e-engine": {result: $result}
  }' <<< "$baseline")
  if [[ $result == missing ]]; then RESULTS=$(jq 'del(."e2e-engine")' <<< "$RESULTS"); fi
  expected=fail
  if [[ $result == success ]]; then expected=pass; fi
  expect "$expected"
done

# Execute the actual matrix selection to catch WebKit becoming conditional on native macOS jobs.
awk '
  /      - id: e2e$/ { step=1; next }
  step && /        run: \|/ { body=1; next }
  body && /^          / { sub(/^          /, ""); print; next }
  body { exit }
' "$workflow" > "$scratch/matrix.sh"
[[ -s $scratch/matrix.sh ]]
export GITHUB_OUTPUT="$scratch/matrix-output"
for profile in ui linux; do
  : > "$GITHUB_OUTPUT"
  PROFILE=$profile GITHUB_EVENT_NAME=pull_request FULL_WEBKIT=false bash "$scratch/matrix.sh"
  sed -n 's/^matrix=//p' "$GITHUB_OUTPUT" | jq -e 'length == 1 and .[0].browser == "chromium" and .[0].shard == "1/1"'
  grep -qx 'chromium-full=false' "$GITHUB_OUTPUT"
done
for event in pull_request push merge_group; do
  : > "$GITHUB_OUTPUT"
  PROFILE=ui GITHUB_EVENT_NAME=$event FULL_WEBKIT=true bash "$scratch/matrix.sh"
  grep -qx 'chromium-full=true' "$GITHUB_OUTPUT"
  sed -n 's/^matrix=//p' "$GITHUB_OUTPUT" | jq -e 'length == 5'
done
sed -n '/name: "Verified UI and Chromium/,/run: ":"/p' "$workflow" | grep -Fq "needs.changes.outputs.chromium-full == 'true'"
: > "$GITHUB_OUTPUT"
bash "$scratch/matrix.sh"
grep -qx 'webkit=true' "$GITHUB_OUTPUT"
sed -n 's/^matrix=//p' "$GITHUB_OUTPUT" | jq -e '
  length == 5 and
  ([.[] | select(.browser == "chromium") | .shard] == ["1/3", "2/3", "3/3"]) and
  ([.[] | select(.browser == "webkit" and .os == "macos-latest") | .shard] == ["1/2", "2/2"])
'

# Reusing UI and Chromium still requires WebKit unless it has its own proof.
UI_VERIFIED=42
RESULTS=$(jq '.ui.result = "skipped"' <<< "$baseline")
expect pass
: > "$GITHUB_OUTPUT"
bash "$scratch/matrix.sh"
sed -n 's/^matrix=//p' "$GITHUB_OUTPUT" | jq -e 'map(.browser) == ["webkit","webkit"]'
RESULTS=$(jq '."e2e-engine".result = "skipped"' <<< "$RESULTS")
expect fail
WEBKIT_VERIFIED=42
expect pass
: > "$GITHUB_OUTPUT"
bash "$scratch/matrix.sh"
grep -Fxq 'matrix=[]' "$GITHUB_OUTPUT"
grep -qx 'webkit=false' "$GITHUB_OUTPUT"
GITHUB_EVENT_NAME=pull_request expect fail
GITHUB_EVENT_NAME=merge_group expect fail
GITHUB_REF=refs/heads/other expect fail
WEBKIT_VERIFIED=43 expect fail
UI_VERIFIED=invalid WEBKIT_VERIFIED=invalid expect fail
UI_VERIFIED='' expect fail
RESULTS=$(jq '.ui.result = "failure"' <<< "$RESULTS")
expect fail
UI_VERIFIED=''
: > "$GITHUB_OUTPUT"
bash "$scratch/matrix.sh"
sed -n 's/^matrix=//p' "$GITHUB_OUTPUT" | jq -e 'map(.browser) == ["chromium","chromium","chromium"]'

# The reusable job must use the same selection as the gate, without a profile override.
condition=$(sed -n '/^  website:/,/^  check:/p' "$workflow" | sed -n 's/^    if: //p')
# GitHub also accepts explicit expression delimiters for job conditions.
condition=${condition#"\${{"}
condition=${condition%'}}'}
condition=$(sed 's/^[[:space:]]*//; s/[[:space:]]*$//' <<< "$condition")
[[ $condition == "needs.changes.outputs.website == 'true'" ]]
printf 'CI website, format and browser gate tests passed\n'
