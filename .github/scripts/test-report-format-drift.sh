#!/usr/bin/env bash
set -euo pipefail

reporter=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/report-format-drift.sh
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
mkdir "$scratch/bin"
title="每晚的 Agent session format drift 检查失败"
run_url=https://github.com/test/repo/actions/runs/42/attempts/2

export GITHUB_REPOSITORY=test/repo GITHUB_SERVER_URL=https://github.com GITHUB_RUN_ID=42 GITHUB_RUN_ATTEMPT=2
export ASSIGNEE=owner PATH="$scratch/bin:$PATH" CI_FIXTURES="$scratch"
# The fake records each call's arguments as one JSON array per line.
cat > "$scratch/bin/gh" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
[[ $1 == api ]]
printf '%s\0' "${@:2}" | jq -cRs 'split("\u0000")[:-1]' >> "$CI_FIXTURES/calls"
case "$2" in
  'repos/test/repo/actions/runs/42/attempts/2/jobs?per_page=100') cat "$CI_FIXTURES/jobs" ;;
  'repos/test/repo/issues?state=open&creator=github-actions%5Bbot%5D&per_page=100') cat "$CI_FIXTURES/issues" ;;
  repos/test/repo/issues) echo '{"number":9,"html_url":"https://github.com/test/repo/issues/9"}' ;;
  repos/test/repo/issues/*/comments) echo '{}' ;;
  *) echo "Unexpected request: $2" >&2; exit 1 ;;
esac
EOF
chmod +x "$scratch/bin/gh"
cat > "$scratch/jobs" <<'EOF'
{"jobs":[
{"name":"detect (preview) / Official recordings (preview, offline models)","status":"completed","conclusion":"failure",
"steps":[{"name":"Install selected official CLIs (installation failures)","conclusion":"success"},
{"name":"Check adapter discovery, records and resumed turns (format failures)","conclusion":"failure"},
{"name":"Compare the raw recording with the official SDK's local reader","conclusion":"skipped"}]},
{"name":"Report the failure to its owner","status":"in_progress","conclusion":null,"steps":[]}]}
EOF

report() {
  : > "$scratch/calls"
  bash "$reporter" > /dev/null
}

# The write is the last call; its arguments must include every expected one.
expect_write() {
  local endpoint=$1
  shift
  jq -es --arg endpoint "$endpoint" '
    last | .[0] == $endpoint and (.[1:] as $args | all($ARGS.positional[]; IN($args[])))
  ' --args "$@" < "$scratch/calls" > /dev/null || {
    echo "Expected a write to $endpoint with: $*" >&2
    cat "$scratch/calls" >&2
    exit 1
  }
  [[ $(grep -c '"-f"' "$scratch/calls") == 1 ]] || { echo "Expected exactly one write" >&2; exit 1; }
}

expect_body() {
  local body
  body=$(jq -rs 'last | .[] | select(startswith("body=")) | ltrimstr("body=")' < "$scratch/calls")
  for text in "$@"; do
    [[ $body == *"$text"* ]] || { echo "Body lacks '$text':" >&2; echo "$body" >&2; exit 1; }
  done
}

# A first failure opens an issue for the owner, naming the job and step that failed.
echo '[]' > "$scratch/issues"
report
expect_write repos/test/repo/issues "title=$title" "assignees[]=owner"
expect_body "$run_url" agent-format-42-2-latest agent-format-42-2-preview docs/agent-format-drift.md \
  "- detect (preview) / Official recordings (preview, offline models)：Check adapter discovery, records and resumed turns (format failures)"

# A new repository can report drift before it designates a maintainer.
ASSIGNEE='' report
expect_write repos/test/repo/issues "title=$title"
if grep -q 'assignees' "$scratch/calls"; then exit 1; fi

# Another open issue or a pull request with the same title does not take the report.
cat > "$scratch/issues" <<EOF
[{"number":3,"title":"Something else"},{"number":4,"title":"$title","pull_request":{}}]
EOF
report
expect_write repos/test/repo/issues "title=$title" "assignees[]=owner"

# Later failures comment on the issue still open instead of opening another.
cat > "$scratch/issues" <<EOF
[{"number":3,"title":"Something else"},{"number":7,"title":"$title"}]
EOF
report
expect_write repos/test/repo/issues/7/comments
expect_body "$run_url" agent-format-42-2-latest agent-format-42-2-preview "Check adapter discovery, records and resumed turns (format failures)"

# A job stopped without a failed step, such as by its time limit, is still named.
cat > "$scratch/jobs" <<'EOF'
{"jobs":[{"name":"detect (preview) / Official recordings (preview, offline models)","status":"completed","conclusion":"cancelled",
"steps":[{"name":"Generate real sessions without external networking (recording failures)","conclusion":"cancelled"}]}]}
EOF
report
expect_body "- detect (preview) / Official recordings (preview, offline models)：没有失败的步骤，任务以 cancelled 结束"

echo "Nightly drift reporting tests passed"
