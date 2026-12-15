import "./LibraryModes.css";
import { SegmentedControl } from "../shared/SegmentedControl";
import { Icon } from "../shared/Icon";
import { Button } from "../shared/Button";
import { useLayoutEffect, useMemo, useState, type ReactNode } from "react";
import { useApi, errorDetail } from "../api";
import { defineMessages, useMessages } from "../lib/i18n";
import { MoreMenu, type MoreItem } from "../shared/MoreMenu";
import { ProblemText } from "./ProblemText";
import { useLibraryModePicker } from "./LibraryControls";
import type { ReadingOptions } from "./LibraryDocument";
const messages = defineMessages(
  {
    mode: "阅读模式",
    short: "精简",
    long: "完整",
    actions: "文件操作",
    find: "在正文中查找",
    compact: "精简阅读",
    full: "完整阅读",
    user: "只看我说的",
    times: "显示每条消息时间",
    expand: "展开全部工作过程",
    collapse: "收起全部工作过程",
    reveal: "在文件夹中显示",
    open: "用默认应用打开",
    actionFailed: "无法打开文件",
  },
  {
    mode: "Reading mode",
    short: "Compact",
    long: "Full",
    actions: "File actions",
    find: "Find in document",
    compact: "Compact reading",
    full: "Full reading",
    user: "Only my messages",
    times: "Show message times",
    expand: "Expand all work logs",
    collapse: "Collapse all work logs",
    reveal: "Show in folder",
    open: "Open in default app",
    actionFailed: "Could not open file",
  },
);
export function LibraryFileActions({
  path,
  shareMenu,
  toggle,
  focus,
  search,
  title,
  options,
  update,
  logs,
  find,
}: {
  path: string;
  shareMenu: ((items: MoreItem[]) => void) | undefined;
  toggle?: ReactNode;
  focus: ReactNode;
  search: ReactNode;
  title: string;
  find: () => void;
  options: ReadingOptions | null;
  update: (next: ReadingOptions) => void;
  logs: ((expand: boolean) => void) | null;
}) {
  const api = useApi(),
    t = useMessages(messages);
  const picker = useLibraryModePicker();
  const [error, setError] = useState<unknown>(null);
  const items = useMemo((): MoreItem[] => {
    async function launch(reveal: boolean) {
      setError(null);
      try {
        await api.launchLibraryDocument(path, reveal);
      } catch (e) {
        setError(e);
      }
    }
    return [
      { label: t.reveal, onSelect: () => void launch(true) },
      { label: t.open, onSelect: () => void launch(false) },
      ...(options && picker === "menu"
        ? [
            "divider" as const,
            ...(["compact", "full", "user"] as const).map((mode) => ({
              label: t[mode],
              checked: options.mode === mode,
              onSelect: () => update({ ...options, mode }),
            })),
          ]
        : []),
      ...(options
        ? [
            "divider" as const,
            {
              label: t.times,
              checked: options.times,
              onSelect: () => update({ ...options, times: !options.times }),
            },
            ...(options.mode === "compact" && logs
              ? [
                  { label: t.expand, onSelect: () => logs(true) },
                  { label: t.collapse, onSelect: () => logs(false) },
                ]
              : []),
          ]
        : []),
    ];
  }, [api, path, t, options, update, logs, picker]);
  // The scope menu owns copy feedback across file changes. Only contribute this file's actions while mounted.
  useLayoutEffect(() => {
    if (!shareMenu) return;
    shareMenu(items);
    return () => shareMenu([]);
  }, [items, shareMenu]);
  return (
    <>
      <span title={path}>{title}</span>
      {search}
      <div className="library-file-tools" hidden={Boolean(search)}>
        {options && picker === "segments" && (
          <SegmentedControl<ReadingOptions["mode"]>
            size="small"
            label={t.mode}
            value={options.mode}
            options={[
              { value: "compact", label: t.short },
              { value: "full", label: t.long },
              { value: "user", label: t.user },
            ]}
            onChange={(mode) => update({ ...options, mode })}
          />
        )}
        {options && picker === "select" && (
          <select
            className="library-mode-select"
            aria-label={t.mode}
            value={options.mode}
            onChange={(e) => update({ ...options, mode: e.target.value as ReadingOptions["mode"] })}
          >
            <option value="compact">{t.short}</option>
            <option value="full">{t.long}</option>
            <option value="user">{t.user}</option>
          </select>
        )}
        <Button
          small
          data-icon-only=""
          variant="ghost"
          aria-label={t.find}
          onClick={(event) => {
            event.currentTarget.focus({ preventScroll: true });
            find();
          }}
        >
          <Icon>
            <circle cx="10.5" cy="10.5" r="6.5" />
            <path d="m16 16 5 5" />
          </Icon>
        </Button>
        {focus}
      </div>
      {toggle}
      {!shareMenu && <MoreMenu floating label={t.actions} items={items} />}
      {error != null && (
        <ProblemText role="alert" detail={errorDetail(error)}>
          {t.actionFailed}
        </ProblemText>
      )}
    </>
  );
}
