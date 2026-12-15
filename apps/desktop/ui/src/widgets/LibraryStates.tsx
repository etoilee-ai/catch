import { errorDetail } from "../api";
import { defineMessages, useMessages } from "../lib/i18n";
import { Button } from "../shared/Button";
import { Icon } from "../shared/Icon";
import { SkeletonBlock } from "../shared/states";
import { usePendingAction } from "../shared/pending";
import { ProblemText } from "./ProblemText";

const messages = defineMessages(
  {
    choose: "选择文件开始阅读",
    noFiles: "还没有会话文件",
    noToday: "今天还没有可阅读的会话文件",
    folderEmpty: "这个文件夹还没有会话文件",
    noMatches: "没有匹配的会话文件",
    clear: "清除筛选",
    reading: "正在读取文件列表",
    updateFailed: "自动更新失败，仍显示上次读取的内容",
    retry: "重试",
  },
  {
    choose: "Choose a file to start reading",
    noFiles: "No conversation files yet",
    noToday: "No readable conversation files for today yet",
    folderEmpty: "No conversation files in this folder",
    noMatches: "No matching conversations",
    clear: "Clear filter",
    reading: "Reading file list",
    updateFailed: "Automatic update failed. Showing the last read content",
    retry: "Retry",
  },
);

export function LibraryEmpty({
  kind,
  onClear,
}: {
  kind: "choose" | "noFiles" | "noToday" | "folderEmpty" | "noMatches";
  onClear?: () => void;
}) {
  const t = useMessages(messages);
  return (
    <div
      className={kind === "noMatches" ? "library-empty library-no-matches" : "library-empty"}
      data-kind={kind}
    >
      {kind === "choose" && (
        <Icon size={24}>
          <path d="M6 3h8l4 4v14H6z M14 3v5h4 M9 12h6 M9 16h6" />
        </Icon>
      )}
      <p>{t[kind]}</p>
      {kind === "noMatches" && onClear && (
        <button type="button" className="library-clear-action" onClick={onClear}>
          {t.clear}
        </button>
      )}
    </div>
  );
}

export function LibraryListSkeleton() {
  const t = useMessages(messages);
  return (
    <ul className="library-list-skeleton" aria-label={t.reading} aria-busy="true">
      {Array.from({ length: 4 }, (_, index) => (
        <li key={index}>
          <SkeletonBlock shape="line" />
        </li>
      ))}
    </ul>
  );
}

export function LibraryUpdateFailure({ error, retry }: { error: unknown; retry: () => Promise<unknown> }) {
  const t = useMessages(messages);
  const pending = usePendingAction(() => retry().catch(() => {}));
  return (
    <div className="library-update-failure">
      <ProblemText
        role="alert"
        detail={errorDetail(error)}
        action={
          <Button small variant="ghost" pending={pending.pending} onClick={pending.start}>
            {t.retry}
          </Button>
        }
      >
        {t.updateFailed}
      </ProblemText>
    </div>
  );
}
