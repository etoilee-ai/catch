import { useRef, type ReactNode } from "react";

import { useApi, errorDetail, failureSentence } from "../api";
import type { ContextText, CopiedContext } from "../api";
import { defineMessages, useLocale, useMessages } from "../lib/i18n";
import { Button } from "../shared/Button";
import { Icon } from "../shared/Icon";
import { MoreMenu, type MoreItem } from "../shared/MoreMenu";
import { PaneClose } from "../shared/PaneClose";
import { usePendingAction } from "../shared/pending";
import { useCopyShortcut } from "../shared/keyboard";
import "./CopyContext.css";
import { ProblemText } from "./ProblemText";
import { useContextCopyFeedback } from "./contextCopyFeedback";

const messages = defineMessages(
  {
    copied: "已复制",
    masking: (masked: number) => `已打码 ${masked} 处，粘贴前请检查`,
    cannotCopy: "没能复制",
    close: "关闭复制提示",
  },
  {
    copied: "Copied",
    masking: (masked) => `${masked} ${masked === 1 ? "secret" : "secrets"} masked. Check before pasting.`,
    cannotCopy: "Couldn't copy",
    close: "Dismiss copy feedback",
  },
);

/**
 * A button that puts context for another agent on the clipboard (PRD FR-18, FR-30). Masking can
 * miss a secret, so every copy says how many were masked and asks the user to check the text
 * before pasting it (ADR-0004 §4). After a failure the same button tries again.
 */
export function CopyContext({
  what,
  label,
  icon,
  read,
  menu,
  compact = false,
  shortcut = false,
}: {
  /** Which context it copies, as usage reports it. */
  what: CopiedContext;
  menu?: {
    label: string;
    fileItems: MoreItem[];
    items: { label: string; onSelect: () => void }[];
    pending: boolean;
  };
  label: string;
  /** Drawn before the label, where the design gives the button an icon. */
  icon?: ReactNode;
  read: () => Promise<ContextText>;
  /** Use a smaller, unframed button beside the project title. */
  compact?: boolean;
  /** ⌘C / Ctrl+C copies too, while nothing is selected. */
  shortcut?: boolean;
}) {
  const api = useApi();
  const t = useMessages(messages);
  const locale = useLocale();
  const root = useRef<HTMLDivElement>(null);
  const feedback = useContextCopyFeedback();
  const dismiss = () => {
    root.current
      ?.querySelector<HTMLButtonElement>('[data-context-copy], button[aria-haspopup="menu"]')
      ?.focus();
    feedback.clear();
  };
  const copy = usePendingAction(async () => {
    if (root.current?.querySelector("[data-copy-feedback]")?.contains(document.activeElement)) {
      root.current
        .querySelector<HTMLButtonElement>('[data-context-copy], button[aria-haspopup="menu"]')
        ?.focus();
    }
    feedback.begin();
    try {
      const text = await read();
      // A context is copied only while its own masking feedback can still be shown.
      if (!root.current) return;
      await api.copyText(text.markdown);
      void api.track({ event: "context_copied", what });
      if (root.current) feedback.succeed(text.masked);
    } catch (error) {
      if (root.current) feedback.fail(error);
    }
  });
  useCopyShortcut(shortcut ? copy.start : null);
  return (
    <div className="copy-context" data-kind={what} ref={root}>
      {menu ? (
        <MoreMenu
          floating
          label={menu.label}
          pending={menu.pending || copy.pending}
          items={[
            ...menu.fileItems,
            ...(menu.fileItems.length ? ["divider" as const] : []),
            { label, onSelect: copy.start },
            ...menu.items,
          ]}
        />
      ) : (
        <Button
          small={compact}
          data-context-copy=""
          aria-label={label}
          onClick={copy.start}
          pending={copy.pending}
          variant="ghost"
          icon={
            feedback.copied ? (
              <Icon size={compact ? 14 : 16}>
                <path d="m5 12 4 4L19 6" />
              </Icon>
            ) : (
              icon
            )
          }
        >
          {feedback.copied ? t.copied : label}
        </Button>
      )}
      {feedback.result && (
        <div
          className="copy-context-feedback"
          data-copy-feedback=""
          role={feedback.result.kind === "failed" ? "alert" : "status"}
          data-failed={feedback.result.kind === "failed" || undefined}
          onMouseEnter={() => feedback.pause(true)}
          onMouseLeave={(event) => {
            if (!event.currentTarget.contains(document.activeElement)) feedback.pause(false);
          }}
          onFocusCapture={() => feedback.pause(true)}
          onBlurCapture={(event) => {
            if (
              !event.currentTarget.contains(event.relatedTarget) &&
              !event.currentTarget.matches(":hover")
            ) {
              feedback.pause(false);
            }
          }}
        >
          <ProblemText
            key={feedback.result.kind === "failed" ? errorDetail(feedback.result.error) : "copied"}
            as="div"
            className="copy-context-note"
            detail={feedback.result.kind === "failed" ? errorDetail(feedback.result.error) : null}
          >
            {feedback.result.kind === "copied" ? (
              <>
                <span className="visually-hidden">{t.copied} </span>
                {t.masking(feedback.result.masked)}
              </>
            ) : (
              failureSentence(t.cannotCopy, feedback.result.error, locale)
            )}
          </ProblemText>
          <PaneClose label={t.close} onClose={dismiss} />
        </div>
      )}
    </div>
  );
}
