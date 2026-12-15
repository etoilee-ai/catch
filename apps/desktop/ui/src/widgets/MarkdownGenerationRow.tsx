import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useId, useLayoutEffect, useRef } from "react";
import { errorDetail, useApi } from "../api";
import { defineMessages, useMessages } from "../lib/i18n";
import { appKeys, markdownGenerationQuery } from "../queries/app";
import { Button } from "../shared/Button";
import { usePendingAction } from "../shared/pending";
import { Spinner } from "../shared/Spinner";
import { ProblemText } from "./ProblemText";
import { useReadView } from "./ReadView";

const messages = defineMessages(
  {
    first: "生成 Markdown 会话库",
    automatic: "自动更新",
    preparing: "正在准备会话库…",
    generating: (checked: number, total: number) => `正在生成会话文件，已检查 ${checked} / ${total} 个会话`,
    current: "已同步",
    paused: "已暂停，已有文件仍可阅读",
    failed: "无法生成会话文件，请检查磁盘空间和目录权限",
    readFailed: "读不到会话库生成状态",
    changeFailed: "无法更改自动更新设置，请检查目录权限后重试。",
    retry: "重试生成",
  },
  {
    first: "Generate Markdown library",
    automatic: "Automatic updates",
    preparing: "Preparing the conversation library…",
    generating: (checked: number, total: number) =>
      `Generating files · ${checked} of ${total} conversations checked`,
    current: "Up to date",
    paused: "Paused. Existing files are available to read.",
    failed: "Couldn’t generate conversation files. Check disk space and folder permissions.",
    readFailed: "Couldn’t read the library generation status",
    changeFailed: "Couldn’t change automatic updates. Check folder permissions and try again.",
    retry: "Retry generation",
  },
);

export function MarkdownGenerationRow({
  folder,
  onEditing,
}: {
  folder?: ReactNode;
  onEditing?: ((editing: boolean) => void) | undefined;
}) {
  const t = useMessages(messages);
  const api = useApi();
  const client = useQueryClient();
  const statusId = useId();
  const switchButton = useRef<HTMLButtonElement>(null);
  const retryTrigger = useRef<Element | null>(null);
  const view = useReadView(useQuery(markdownGenerationQuery(api)), { title: t.readFailed, reading: null });
  const change = useMutation({
    mutationKey: appKeys.markdownGeneration,
    mutationFn: (enabled: boolean) => api.setMarkdownGeneration(enabled),
    onMutate: () => onEditing?.(true),
    onSuccess: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: appKeys.markdownLibrary }),
        client.invalidateQueries({ queryKey: appKeys.markdownGeneration }),
      ]);
      onEditing?.(false);
    },
  });
  const toggle = usePendingAction(() =>
    change.mutateAsync(view.ready && view.data.kind === "paused").catch(() => {}),
  );
  const retry = usePendingAction(() => {
    retryTrigger.current = document.activeElement;
    return change.mutateAsync(true).catch(() => {
      retryTrigger.current = null;
    });
  });
  const kind = view.ready ? view.data.kind : null;
  useLayoutEffect(() => {
    if (retry.pending) return;
    const trigger = retryTrigger.current;
    retryTrigger.current = null;
    // Once retry disappears, continue at the switch without taking focus the user moved elsewhere.
    if (kind !== "failed" && trigger && !trigger.isConnected && document.activeElement === document.body) {
      switchButton.current?.focus({ preventScroll: true });
    }
  }, [retry.pending, kind]);
  if (!view.ready) return view.shown;
  const state = view.data;
  const label = state.kind === "generating" ? t.generating(state.checked, state.total) : t[state.kind];
  return (
    <>
      <div className="settings-row markdown-library-row">
        <div className="settings-row-main">
          <span className="settings-row-name">{folder ? t.first : t.automatic}</span>
          <div
            className="markdown-library-status"
            data-failed={state.kind === "failed" || undefined}
            id={statusId}
            role="status"
          >
            {folder && state.kind !== "failed" ? folder : label}
          </div>
        </div>
        {state.kind === "failed" && (
          <Button
            small
            variant="ghost"
            pending={retry.pending}
            disabled={toggle.pending}
            onClick={retry.start}
          >
            {t.retry}
          </Button>
        )}
        <button
          type="button"
          role="switch"
          className="markdown-library-switch"
          ref={switchButton}
          aria-label={folder ? t.first : t.automatic}
          aria-describedby={statusId}
          aria-checked={state.kind !== "paused"}
          aria-disabled={toggle.pending || undefined}
          aria-busy={toggle.pending || undefined}
          disabled={retry.pending}
          onClick={toggle.start}
        >
          <span className="markdown-library-thumb" aria-hidden="true">
            {toggle.shown && <Spinner />}
          </span>
        </button>
      </div>
      {change.isError && (
        <ProblemText className="markdown-library-problem" role="alert" detail={errorDetail(change.error)}>
          {t.changeFailed}
        </ProblemText>
      )}
    </>
  );
}
