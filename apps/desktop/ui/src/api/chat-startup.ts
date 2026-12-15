import type { ChatIssue } from "@catch/bindings";

import { defineMessages, type Locale } from "../lib/i18n";

type StartupFailure = Extract<ChatIssue, { code: "startup_failed" }>;

const messages = defineMessages(
  {
    spawn_failed: "无法启动 Agent 适配器。请检查可执行文件权限，或重新安装 Catch。",
    transport_closed: "Agent 在连接准备好前断开。请重试；若仍失败，请更新 Agent CLI 和 Catch。",
    timed_out: "Agent 未能及时完成连接准备。请重试；若仍无响应，请在终端检查 Agent CLI 能否运行。",
    authentication: "Agent 需要登录。请在终端登录 Agent CLI，然后重新连接。",
    protocol: "Agent 返回了通信协议错误。请更新 Agent CLI 和 Catch 后重试。",
    other: "Agent 未能准备好会话。请查看详情后重试。",
    spawn: "启动进程",
    initialize: "初始化连接",
    session: "打开会话",
    stage: (value: string) => `阶段：${value}`,
    exit: (value: string) => `进程退出状态（清理后）：${value}`,
  },
  {
    spawn_failed: "Could not start the agent adapter. Check executable permissions or reinstall Catch.",
    transport_closed:
      "The agent disconnected before it was ready. Retry; if it persists, update the agent CLI and Catch.",
    timed_out:
      "The agent did not become ready in time. Retry; if it remains unresponsive, check whether its CLI runs in a terminal.",
    authentication: "The agent needs a login. Sign in to its CLI in a terminal, then reconnect.",
    protocol:
      "The agent returned a communication protocol error. Update the agent CLI and Catch, then retry.",
    other: "The agent could not prepare the conversation. Check the details and retry.",
    spawn: "Start process",
    initialize: "Initialize connection",
    session: "Open session",
    stage: (value) => `Stage: ${value}`,
    exit: (value) => `Process exit status (after cleanup): ${value}`,
  },
);

export function startupFailureText(failure: StartupFailure, locale: Locale): string {
  const t = messages[locale];
  return t[failure.reason];
}

export function startupFailureDetail(failure: StartupFailure, locale: Locale): string {
  const t = messages[locale];
  return [
    t.stage(t[failure.stage]),
    typeof failure.exit_status === "string" ? t.exit(failure.exit_status) : null,
    failure.detail,
  ]
    .filter((line) => line !== null)
    .join("\n");
}
