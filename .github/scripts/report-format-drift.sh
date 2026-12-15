#!/usr/bin/env bash
set -euo pipefail

# Reports a failed nightly drift run. Later failing nights comment on the issue still
# open instead of opening one each night, so one upstream change stays one thread until it is closed.
: "${GITHUB_REPOSITORY:?}" "${GITHUB_SERVER_URL:?}" "${GITHUB_RUN_ID:?}" "${GITHUB_RUN_ATTEMPT:?}"

repo="repos/$GITHUB_REPOSITORY"
title="每晚的 Agent session format drift 检查失败"
run="$GITHUB_SERVER_URL/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID/attempts/$GITHUB_RUN_ATTEMPT"
artifact="agent-format-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT"

# Step names carry the failure stage: installation, recording or Catch's own reading.
failed=$(gh api "$repo/actions/runs/$GITHUB_RUN_ID/attempts/$GITHUB_RUN_ATTEMPT/jobs?per_page=100" | jq -r '
  .jobs[] | select(.status == "completed" and (.conclusion | IN("success", "skipped") | not))
  | ([.steps[] | select(.conclusion == "failure") | .name] | first) as $step
  | "- \(.name)：\($step // "没有失败的步骤，任务以 \(.conclusion) 结束")"
')

open=$(gh api "$repo/issues?state=open&creator=github-actions%5Bbot%5D&per_page=100" |
  jq -r --arg title "$title" '[.[] | select(.pull_request == null and .title == $title) | .number] | first // empty')

if [[ -n $open ]]; then
  gh api "$repo/issues/$open/comments" -f body="又一次失败：$run

$failed

录制产物按渠道命名为 \`$artifact-latest\` 和 \`$artifact-preview\`（如已生成，保留 7 天）" > /dev/null
  echo "Commented on issue #$open"
else
  fields=(-f "title=$title")
  if [[ -n ${ASSIGNEE:-} ]]; then
    fields+=(-f "assignees[]=$ASSIGNEE")
  fi
  url=$(gh api "$repo/issues" "${fields[@]}" -f body="每晚离线录制 Claude Code（latest、next）和 Codex（latest、alpha）的会话，覆盖 CLI 和 Codex 桌面端使用的 app-server，再用 Catch 读取。失败的检查见 $run

$failed

录制产物按渠道命名为 \`$artifact-latest\` 和 \`$artifact-preview\`（如已生成，保留 7 天）。

处理方法见 \`docs/agent-format-drift.md\`。先按失败的步骤判断阶段：安装或录制失败不说明 Catch 的解析有问题；读取失败时按「Reviewing a format change」审查新版本，需要时更新适配器和 \`scripts/agent-format/contract.json\` 的 \`pins.cli\`。

之后每晚的失败都会评论在这里，修好后关闭这个 issue。" | jq -r .html_url)
  echo "Opened $url"
fi
