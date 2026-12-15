import { useState } from "react";
import { useApi } from "../api";
import { defineMessages, useLocale, useMessages } from "../lib/i18n";
import { useNow } from "../lib/now";
import type { MoreItem } from "../shared/MoreMenu";
import { Button } from "../shared/Button";
import { CopyContext } from "./CopyContext";
import { libraryProject, type LibraryOrigin } from "./library-navigation";

const messages = defineMessages(
  {
    today: "今天",
    all: "全部会话",
    viewAll: "查看全部会话",
    viewToday: "只看今天",
    actions: "今日会话操作",
    copy: "复制今天的对话清单",
  },
  {
    today: "Today",
    all: "All conversations",
    viewAll: "View all conversations",
    viewToday: "Today only",
    actions: "Today's conversation actions",
    copy: "Copy today's conversation list",
  },
);

export function useLibraryScope(origin: LibraryOrigin) {
  const t = useMessages(messages);
  const now = useNow();
  const [all, setAll] = useState(false);
  const since =
    origin.kind === "home" && !all
      ? new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
      : null;
  return {
    since,
    historyKey: since === null ? libraryProject(origin) : `home-today:${since}`,
    scope: origin.kind === "home" && (
      <div className="library-scope">
        <strong>{since === null ? t.all : t.today}</strong>
        <Button small variant="ghost" onClick={() => setAll(!all)}>
          {since === null ? t.viewToday : t.viewAll}
        </Button>
      </div>
    ),
  };
}

export function TodayActions({ since, fileItems }: { since: number; fileItems: MoreItem[] }) {
  const api = useApi();
  const locale = useLocale();
  const t = useMessages(messages);
  return (
    <div className="library-project-actions">
      <CopyContext
        what="today"
        label={t.copy}
        read={() => api.todayConversations(since, locale)}
        menu={{ label: t.actions, fileItems, items: [], pending: false }}
      />
    </div>
  );
}
