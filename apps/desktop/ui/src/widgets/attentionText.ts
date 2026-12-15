import { chatIssueText, errorMessage, type AttentionItem, failureSentence } from "../api";
import { defineMessages, useLocale, useMessages } from "../lib/i18n";
import { useConversationTitle } from "../shared/firstSentence";

const messages = defineMessages(
  {
    heading: "要处理",
    cannotRead: "读不到要处理的对话",
    needsApproval: "等你批准",
    needsAnswer: "等你回答",
    failed: "失败了",
    interrupted: "中断了",
    finished: "完成了",
    running: "进行中",
    asksApproval: (title: string) => `请求权限：${title}`,
    asksAnswer: (title: string) => `在问你：${title}`,
    failedBecause: (reason: string) => `出错：${reason}`,
    failedWithoutReason: "这一轮出错结束",
    connectionLost: (reason: string) => `连接断开：${reason}`,
    quitDuringTurn: "Catch 退出时这一轮还没结束",
    finishedUnseen: "这一轮已结束，你还没看过",
    working: "Agent 正在做这一轮",
    notRead: "Catch 还没读到这个对话的记录",
    noWords: "（没有文字输入）",
    ignore: "忽略",
    ignoreConversation: (title: string) => `忽略「${title}」`,
    cannotIgnore: (title: string) => `没能忽略「${title}」`,
  },
  {
    heading: "Needs you",
    cannotRead: "Can't read what needs you",
    needsApproval: "Needs approval",
    needsAnswer: "Needs an answer",
    failed: "Failed",
    interrupted: "Interrupted",
    finished: "Finished",
    running: "Running",
    asksApproval: (title) => `Asks permission: ${title}`,
    asksAnswer: (title) => `Asks you: ${title}`,
    failedBecause: (reason) => `Error: ${reason}`,
    failedWithoutReason: "This turn ended with an error",
    connectionLost: (reason) => `Connection lost: ${reason}`,
    quitDuringTurn: "Catch quit before this turn ended",
    finishedUnseen: "This turn ended; you haven't looked yet",
    working: "The agent is working on this turn",
    notRead: "Catch hasn't read this conversation's records yet",
    noWords: "(no text input)",
    ignore: "Ignore",
    ignoreConversation: (title) => `Ignore "${title}"`,
    cannotIgnore: (title) => `Couldn't ignore "${title}"`,
  },
);

/** How 要处理 names a conversation, its state and why, the same on every page that lists it. */
export function useAttentionText() {
  const t = useMessages(messages);
  const locale = useLocale();
  const titleOf = useConversationTitle();
  const title = (item: AttentionItem) =>
    item.session === null ? t.notRead : (titleOf(item.session) ?? t.noWords);
  return {
    heading: t.heading,
    cannotRead: (error: unknown) => failureSentence(t.cannotRead, error, locale),
    title,
    status: (state: AttentionItem["state"]) =>
      state.kind === "waiting"
        ? state.request === "permission"
          ? t.needsApproval
          : t.needsAnswer
        : t[state.kind],
    reason: (state: AttentionItem["state"]) => {
      switch (state.kind) {
        case "waiting":
          return state.request === "permission" ? t.asksApproval(state.title) : t.asksAnswer(state.title);
        case "failed":
          return state.reason === null
            ? t.failedWithoutReason
            : t.failedBecause(chatIssueText(state.reason, locale));
        case "interrupted":
          if (state.reason === null) return t.quitDuringTurn;
          return t.connectionLost(
            state.reason.kind === "diagnostic" ? state.reason.message : errorMessage(state.reason, locale),
          );
        case "finished":
          return t.finishedUnseen;
        case "running":
          return t.working;
      }
    },
    ignore: t.ignore,
    ignoreConversation: t.ignoreConversation,
    cannotIgnore: (item: AttentionItem, error: unknown) =>
      failureSentence(t.cannotIgnore(title(item)), error, locale),
  };
}
