import { useCallback, useLayoutEffect, useRef, useState, type RefCallback } from "react";
import { useApi, type ChatDetail, type ChatEntry } from "../../../api";
import { ActionFailure } from "./ActionFailure";
import { useMessages } from "../../../lib/i18n";
import { Button } from "../../../shared/Button";
import { Icon } from "../../../shared/Icon";
import { messages } from "./messages";
import { ToolContent } from "./ToolContent";

/** The full invocation stays available without becoming the tool's visible heading. */
export function ToolInvocation({ entry }: { entry: ChatEntry }) {
  const api = useApi();
  const t = useMessages(messages);
  const text = [...new Set([entry.tool?.name, entry.title, entry.tool?.command].filter(Boolean))].join(
    "\n\n",
  );
  const [copied, setCopied] = useState("");
  const [copying, setCopying] = useState(false);
  const [failure, setFailure] = useState<{ error: unknown } | null>(null);
  if (!text) return null;
  const copy = async () => {
    setFailure(null);
    setCopied("");
    setCopying(true);
    try {
      await api.chatCopy(text);
      setCopied(text);
    } catch (e) {
      setFailure({ error: e });
    } finally {
      setCopying(false);
    }
  };
  return (
    <details className="tool-invocation">
      <summary>{t.originalInvocation}</summary>
      <pre>{text}</pre>
      <Button
        small
        variant="ghost"
        pending={copying}
        icon={
          copied === text && (
            <Icon size={12}>
              <path d="m5 12 4 4L19 6" />
            </Icon>
          )
        }
        onClick={() => void copy()}
      >
        {copied === text ? t.copiedInvocation : t.copyInvocation}
      </Button>
      {copied === text && (
        <span className="visually-hidden" role="status">
          {t.copied}
        </span>
      )}
      <ActionFailure failure={failure} />
    </details>
  );
}

export function ToolEntryContent({
  entry,
  detail,
  outdated,
  load,
  copyDiagnostics,
  diagnosticsCopied,
  restoreCopyFocus,
}: {
  entry: ChatEntry;
  detail: ChatDetail | null;
  load: () => Promise<void>;
  copyDiagnostics: () => Promise<void>;
  diagnosticsCopied: boolean;
  restoreCopyFocus?: () => void;
  outdated?: boolean;
}) {
  const t = useMessages(messages);
  const rawView = useRetiringDiagnosticsFocus(restoreCopyFocus);
  // Absent facts belong to the loaded body too; newer metadata cannot reinterpret it.
  const terminal =
    detail === null ? entry.terminal : detail.view.kind === "text" ? detail.view.terminal : null;
  const hasDiagnostics = Boolean(
    terminal && (detail === null ? entry.detail_bytes > 0 : detail.raw.length > 0),
  );
  return (
    <>
      <ToolInvocation entry={entry} />
      {(terminal?.exit_code != null || terminal?.signal != null) && (
        <p role="status">
          {[
            terminal.exit_code != null ? t.exitCode(terminal.exit_code) : null,
            terminal.signal != null ? t.exitSignal(terminal.signal) : null,
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
      )}
      {entry.unavailable_bytes > 0 ? (
        <p>{t.unavailable(entry.unavailable_bytes)}</p>
      ) : (
        <>
          {detail !== null ? <ToolContent detail={detail} /> : entry.text !== "" && <pre>{entry.text}</pre>}
          {hasDiagnostics && (
            <RawDiagnostics
              detail={detail?.raw ?? null}
              load={load}
              copy={copyDiagnostics}
              copied={diagnosticsCopied}
              viewRef={rawView}
            />
          )}
          {!hasDiagnostics && diagnosticsCopied && <p role="status">{t.copied}</p>}
          {outdated && <p role="status">{t.outdatedOutput}</p>}
          {detail === null && entry.preview_truncated === true && <p>{t.tail(entry.detail_bytes)}</p>}
        </>
      )}
    </>
  );
}

/** Removing the disclosure retires its open state together with its raw DOM. */
function RawDiagnostics({
  detail,
  load,
  copy,
  copied,
  viewRef,
}: {
  detail: string | null;
  load: () => Promise<void>;
  copy: () => Promise<void>;
  copied: boolean;
  viewRef: RefCallback<HTMLDetailsElement>;
}) {
  const t = useMessages(messages);
  const [open, setOpen] = useState(false);
  return (
    <details
      className="tool-invocation tool-diagnostics"
      ref={viewRef}
      onToggle={(event) => {
        setOpen(event.currentTarget.open);
        if (event.currentTarget.open && detail === null) void load();
      }}
    >
      <summary>{t.rawDiagnostics}</summary>
      {open && detail !== null && <pre>{detail}</pre>}
      {/* Explicit focusability keeps native mouse activation on the initiating control. */}
      <Button tabIndex={0} small variant="ghost" onClick={() => void copy()}>
        {t.copyDiagnostics}
      </Button>
      {copied && (
        <span className="visually-hidden" role="status">
          {t.copied}
        </span>
      )}
    </details>
  );
}

/** A live entry transfers only focus held by the disclosure being removed. */
function useRetiringDiagnosticsFocus(restoreCopyFocus?: () => void) {
  const owner = useRef(false);
  const view = useRef<HTMLDetailsElement | null>(null);
  useLayoutEffect(() => {
    owner.current = true;
    return () => {
      owner.current = false;
    };
  }, []);
  return useCallback(
    (node: HTMLDetailsElement | null) => {
      // Ref detachment runs before removal, while the initiating control still owns focus.
      if (!node && owner.current && view.current?.contains(document.activeElement)) restoreCopyFocus?.();
      view.current = node;
    },
    [restoreCopyFocus],
  );
}
