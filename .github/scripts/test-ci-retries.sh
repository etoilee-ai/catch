#!/usr/bin/env bash
set -euo pipefail
workflow=.github/workflows/engine-flows.yml
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
export GITHUB_STEP_SUMMARY="$scratch/summary" GITHUB_OUTPUT="$scratch/output"
export RUNNER_TEMP="$scratch" CATCH_DEV_SERVER=unused
awk '
  /^      - name: Browser flows on the real engine$/ { step=1; next }
  step && /^        run: \|/ { body=1; next }
  body && /^          / { sub(/^          /, ""); print; next }
  body {exit}
' "$workflow" > "$scratch/flows.sh"
[[ -s $scratch/flows.sh ]]
cat > "$scratch/pnpm" <<'MOCK'
#!/usr/bin/env bash
set -eu
[[ " $* " == *' --retries=1 '* && " $* " == *' --add-reporter=json '* ]] || {
  echo "Expected one Playwright retry and a JSON report for $BROWSER" >&2
  exit 1
}
projects=()
for arg in "$@"; do
  if [[ $arg == --project=* ]]; then projects+=("${arg#--project=}"); fi
done
case "$BROWSER:$SHARD" in
  chromium:1/1) [[ ${projects[*]} == chromium && ${CATCH_CHROMIUM_SMOKE:-} == 1 ]] ;;
  chromium:1/3) [[ ${projects[*]} == 'chromium agent-home design content' && -z ${CATCH_CHROMIUM_SMOKE:-} ]] ;;
  webkit:1/2) [[ ${projects[*]} == 'webkit agent-home-webkit design-webkit content-webkit' && -z ${CATCH_CHROMIUM_SMOKE:-} ]] ;;
  *) exit 1 ;;
esac
[[ $OUTCOME != missing ]] || exit 5
jq -n --arg project "$BROWSER" --arg outcome "$OUTCOME" '
  def flow($status):
    {tests:[{projectName:$project, status:$status, results:[{duration:1000}]}]};
  (if $outcome == "mixed" then [flow("flaky"), flow("unexpected")] else [flow($outcome)] end) as $specs |
  {stats:{flaky:([$specs[].tests[] | select(.status == "flaky")] | length)}, suites:[{specs:$specs}]}
' > "$PLAYWRIGHT_JSON_OUTPUT_FILE"
[[ $OUTCOME != unexpected ]] || exit 2
[[ $OUTCOME != mixed ]] || exit 3
MOCK
chmod +x "$scratch/pnpm"
export PATH="$scratch:$PATH"
for mode in chromium:1/1 chromium:1/3 webkit:1/2; do
  browser=${mode%:*}
  export BROWSER=$browser SHARD=${mode#*:}
  : > "$GITHUB_OUTPUT"
  OUTCOME=expected bash -e "$scratch/flows.sh"
  [[ ! -s $GITHUB_OUTPUT ]]
  for outcome in flaky mixed unexpected missing; do
    : > "$GITHUB_OUTPUT"
    : > "$GITHUB_STEP_SUMMARY"
    rm -f "$RUNNER_TEMP/flows.json"
    status=0
    total=1
    case $outcome in
      mixed) total=2; OUTCOME=mixed bash -e "$scratch/flows.sh" || status=$?; [[ $status == 3 ]] ;;
      unexpected) OUTCOME=unexpected bash -e "$scratch/flows.sh" || status=$?; [[ $status == 2 ]]; continue ;;
      missing) OUTCOME=missing bash -e "$scratch/flows.sh" || status=$?; [[ $status == 5 ]]; continue ;;
      flaky) OUTCOME=flaky bash -e "$scratch/flows.sh" ;;
    esac
    grep -qx 'flaky=true' "$GITHUB_OUTPUT"
    grep -Fq -- "- $browser: $total tests, 1 flaky," "$GITHUB_STEP_SUMMARY"
  done
done
