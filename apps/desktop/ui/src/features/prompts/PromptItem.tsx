import { useCallback, useRef, useState } from "react";

import { useMessages } from "../../lib/i18n";
import { Icon } from "../../shared/Icon";
import { isCopyShortcut } from "../../shared/keyboard";
import { ToastMessage } from "../../shared/Toast";
import { MarkdownContent } from "../../shared/MarkdownContent";
import { ProjectSquare } from "../../shared/marks";
import type { Place } from "../../shared/places";
import { messages } from "./messages";
import { PromptCopyIcon, PromptCopyMenu, type MenuPoint } from "./PromptCopyMenu";
import { PromptMatch } from "./PromptMatch";
import { PromptMarkdown } from "./PromptMarkdown";
import { PromptPin } from "./PromptPin";

/** One prompt or 常用 entry, ready to draw. */
export interface Item {
  key: string;
  /** What the user typed, verbatim. */
  text: string;
  /** The line under it: where and when it was sent. */
  meta: string;
  source: Place | undefined;
  /** Why this prompt appears in Frequent. All prompts show a project square instead. */
  commonReason?: { label: string; tip: string };
  /** The colour of the project a prompt in 全部 was sent in. */
  projectColor?: string | null;
  /** Other wordings of a repeated sentence. */
  variants: string[];
  variant?: boolean;
  sentence: string;
  common: boolean;
}

interface PromptItemProps {
  item: Item;
  pattern?: RegExp;
  /** A change to 常用 is being written. */
  busy: boolean;
  saving: boolean;
  onPin: (item: Item) => void;
  onCopy: (item: Item, original?: boolean) => void;
  copyNotice: string | null;
  onOpen: (source: Place, button: HTMLButtonElement) => void;
}

export function PromptItem({
  pattern,
  item,
  busy,
  saving,
  onPin,
  onCopy,
  copyNotice,
  onOpen,
}: PromptItemProps) {
  const t = useMessages(messages);
  const [open, setOpen] = useState(false);
  const [variantsOpen, setVariantsOpen] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [menu, setMenu] = useState<MenuPoint | null>(null);
  const copyButton = useRef<HTMLButtonElement>(null);
  const closeMenu = useCallback((restoreFocus = false) => {
    setMenu(null);
    if (restoreFocus) copyButton.current?.focus({ preventScroll: true });
  }, []);
  const openMenuFromButton = () => {
    const button = copyButton.current?.getBoundingClientRect();
    if (button !== undefined) setMenu({ x: button.left, y: button.bottom });
  };
  const source = item.source;
  return (
    <li
      className="prompt"
      // ⌘C / Ctrl+C on any of the prompt's controls copies it, as its copy button does.
      onKeyDown={(event) => {
        if (!isCopyShortcut(event.nativeEvent)) return;
        event.preventDefault();
        onCopy(item);
      }}
      onContextMenu={(event) => {
        const target = event.target;
        if (!(target instanceof Element) || target.closest("a, .prompt-variants") !== null) return;
        const selection = window.getSelection();
        if (selection && !selection.isCollapsed && selection.getRangeAt(0).intersectsNode(target)) return;

        event.preventDefault();
        if (event.clientX === 0 && event.clientY === 0) openMenuFromButton();
        else setMenu({ x: event.clientX, y: event.clientY });
      }}
    >
      {!item.commonReason && (
        <span className="prompt-square">
          <ProjectSquare color={item.projectColor ?? null} />
        </span>
      )}
      <div className="prompt-main">
        {pattern ? (
          <PromptMatch text={item.text} pattern={pattern} expanded={open} variant={item.variant} />
        ) : (
          <PromptMarkdown text={item.text} open={open} onChange={setHasMore} onExpand={() => setOpen(true)} />
        )}
        <div className="prompt-meta">
          {item.commonReason && (
            <span className="prompt-reason" title={item.commonReason.tip}>
              {item.commonReason.label}
            </span>
          )}
          {source !== undefined ? (
            <button
              type="button"
              className="prompt-source"
              tabIndex={0}
              title={t.openSource}
              aria-label={`${t.openSource} · ${item.meta}`}
              onClick={(event) => onOpen(source, event.currentTarget)}
            >
              <span className="prompt-meta-text">{item.meta}</span>
              <Icon size={12}>
                <path d="m9 6 6 6-6 6" />
              </Icon>
            </button>
          ) : (
            <span className="prompt-meta-text">{item.meta}</span>
          )}
          {(open || hasMore || pattern) && (
            <button type="button" className="prompt-link" aria-expanded={open} onClick={() => setOpen(!open)}>
              {open ? t.collapse : t.expand(Array.from(item.text).length)}
            </button>
          )}
          {item.variants.length > 0 && (
            <button
              type="button"
              className="prompt-link"
              aria-expanded={variantsOpen}
              onClick={() => setVariantsOpen(!variantsOpen)}
            >
              {variantsOpen ? t.collapse : t.variants(item.variants.length)}
            </button>
          )}
          {saving && (
            <span className="prompt-saving" role="status">
              {t.saving}
            </span>
          )}
        </div>
        {variantsOpen && (
          <ul className="prompt-variants">
            {item.variants.map((variant) => (
              <li key={variant}>
                <MarkdownContent text={variant} preserveSource />
              </li>
            ))}
          </ul>
        )}
      </div>
      <PromptPin common={item.common} busy={busy} saving={saving} onClick={() => onPin(item)} />
      <div className="prompt-copy">
        <button
          ref={copyButton}
          type="button"
          className="prompt-action"
          aria-label={t.copyPrompt}
          aria-keyshortcuts="Shift+F10 ContextMenu"
          title={t.copy}
          onClick={() => onCopy(item)}
          onKeyDown={(event) => {
            if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
              event.preventDefault();
              openMenuFromButton();
            }
          }}
        >
          <PromptCopyIcon />
        </button>
        {copyNotice !== null && (
          <div className="prompt-copy-toast" aria-hidden="true">
            <ToastMessage message={copyNotice} />
          </div>
        )}
      </div>
      {menu !== null && <PromptCopyMenu point={menu} onClose={closeMenu} onCopy={() => onCopy(item, true)} />}
    </li>
  );
}
