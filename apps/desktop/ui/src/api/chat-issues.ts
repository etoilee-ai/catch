import type { ChatIssue } from "@catch/bindings";

import { defineMessages, type Locale } from "../lib/i18n";
import { startupFailureDetail, startupFailureText } from "./chat-startup";

const messages = defineMessages(
  {
    archived_only: "这台设备上已没有原始记录。你可以复制上下文，开始一段新会话。",
    invalid_permission: "请选择该请求列出的一项权限。",
    unknown_form_answer: "无法识别表单回复。",
    invalid_form_answer: "回复与请求的表单不符。",
    too_many_connections: "最多同时连接 8 个会话。关闭一个会话后再试。",
    not_ready: "会话还未准备好接收消息。",
    delivery_unknown: "Agent 进程已停止。请先重新打开历史记录确认消息是否已发送。",
    agent_stopped: "Agent 进程已停止。",
    request_finished: "这个请求已结束。",
    answer_no_longer_expected: "Agent 已结束等待回复。",
    runtime_content_unavailable: "当前连接已无法读取原始内容。",
    runtime_closed: "会话连接已关闭。",
    invalid_message: "消息需要包含文字，且大小须小于 1 MiB。",
    invalid_handoff_context: "上下文需要包含文字，且与指令合计须小于 1 MiB。",
    working_directory_not_absolute: "请选择完整的工作目录路径。",
    relay_identity_not_encodable: "原会话标识无法写入交接标记。",
    too_many_handoffs: "请先关闭一个未使用的交接预览。",
    handoff_used: "这个交接预览已使用或关闭。请重新生成预览。",
    identity_changed: "会话标识已变化。重新打开历史记录后再试。",
    file_not_observed: "这段会话的记录中没有这个文件。",
    recorded_directory_missing: "这段会话未记录工作目录，无法查看关联文件。",
    git_timeout: "读取 Git 历史超时。请重试。",
    git_unavailable: "无法读取 Git 历史。",
    no_space_for_message: "当前连接无法再容纳一条消息。",
    memory_limit: "会话已达到 64 MiB 的内存上限。请停止连接，再从 Agent 的历史记录打开。",
    followup_closed: "这一轮已结束接收追问。",
    connection_closed: "Agent 连接已关闭。请先查看历史记录确认消息是否已发送。",
    connection_failed: "无法连接 Agent。请检查 CLI 登录状态和适配器版本。",
    request_failed: "Agent 已结束请求。请先查看历史记录确认消息是否已发送，再决定是否重试。",
    max_tokens: "Agent 达到 token 上限，停止了这一轮。",
    max_turn_requests: "Agent 达到单轮请求次数上限，停止了这一轮。",
    refusal: "Agent 拒绝继续。这条消息和之后的内容不会带入下一轮。",
    cancellation_timed_out: "Agent 未确认取消，其进程已停止。请先重新打开历史记录，再发送消息。",
    protocol_mismatch: "适配器未能协商 ACP v1。请更新内置适配器。",
    reopen_unsupported: "此 Agent 连接无法重新打开已有会话。",
    runtime_panicked: "Catch 内部出错，已结束这段会话的连接。请先查看历史记录确认消息是否已发送。",
    unsupported_agent: (agent: string) => `${agent} 不支持在 Catch 内打开会话。`,
  },
  {
    archived_only:
      "The original source is no longer on this device. Copy the context to start a new conversation.",
    invalid_permission: "Select one of the permission options offered by this request.",
    unknown_form_answer: "The form response is unrecognized.",
    invalid_form_answer: "The answer does not match the requested form.",
    too_many_connections: "Up to eight conversations can be connected. Close one and try again.",
    not_ready: "This conversation is not ready to receive a message.",
    delivery_unknown: "The agent stopped. Reopen its history to check whether your message was delivered.",
    agent_stopped: "The agent process has stopped.",
    request_finished: "This request has ended.",
    answer_no_longer_expected: "The agent is no longer waiting for this answer.",
    runtime_content_unavailable: "The current connection can no longer read the original content.",
    runtime_closed: "The conversation connection has closed.",
    invalid_message: "A message must contain text and be smaller than 1 MiB.",
    invalid_handoff_context: "The context must contain text and be smaller than 1 MiB with the instruction.",
    working_directory_not_absolute: "Choose an absolute path to the working directory.",
    relay_identity_not_encodable: "The source conversation identifier cannot be saved in a handoff marker.",
    too_many_handoffs: "Close an unused handoff preview first.",
    handoff_used: "This preview was already used or closed. Prepare a new preview.",
    identity_changed: "The conversation identifier changed. Reopen its history and try again.",
    file_not_observed: "This file is absent from the recorded conversation.",
    recorded_directory_missing:
      "The conversation has no recorded working directory. File actions are unavailable.",
    git_timeout: "Reading Git history timed out. Try again.",
    git_unavailable: "Git history is unavailable.",
    no_space_for_message: "There is no room for another message in this connection.",
    memory_limit: "This connection reached its 64 MiB memory limit. Reopen it from the agent’s session file.",
    followup_closed: "This turn is no longer accepting follow-up messages.",
    connection_closed: "The agent disconnected. Check its history to see whether your message was delivered.",
    connection_failed: "Could not connect to the agent. Check the CLI login and adapter version.",
    request_failed:
      "The agent ended the request. Check its history to see whether your message was delivered before retrying.",
    max_tokens: "The agent stopped this turn at its token limit.",
    max_turn_requests: "The agent stopped this turn at its limit of requests per turn.",
    refusal: "The agent refused to continue. This message and what followed are left out of the next turn.",
    cancellation_timed_out:
      "The agent did not confirm cancellation. Its process was stopped. Reopen its history before sending another message.",
    protocol_mismatch: "The adapter did not negotiate ACP v1. Update the bundled adapter.",
    reopen_unsupported: "This agent connection cannot reopen an existing conversation.",
    runtime_panicked:
      "Catch hit an internal error and ended this connection. Check its history to see whether your message was delivered.",
    unsupported_agent: (agent) => `Catch cannot open a live conversation for ${agent}.`,
  },
);

export function chatIssueText(issue: ChatIssue, locale: Locale): string {
  const t = messages[locale];
  switch (issue.code) {
    case "startup_failed":
      return startupFailureText(issue, locale);
    case "unsupported_agent":
      return t.unsupported_agent(issue.agent);
    default:
      return t[issue.code];
  }
}

/** The agent's own words about a failed connection or request, for 「详情」. */
export function chatIssueDetail(issue: ChatIssue, locale: Locale = "en"): string | null {
  if (issue.code === "startup_failed") return startupFailureDetail(issue, locale);
  return issue.code === "connection_failed" || issue.code === "request_failed" ? issue.detail : null;
}
