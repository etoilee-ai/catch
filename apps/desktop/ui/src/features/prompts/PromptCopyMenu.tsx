import { useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";

import { useMessages } from "../../lib/i18n";
import { Icon } from "../../shared/Icon";
import "../../shared/MoreMenu.css";
import { messages } from "./messages";

export interface MenuPoint {
  x: number;
  y: number;
}

export function PromptCopyMenu({
  point,
  onClose,
  onCopy,
}: {
  point: MenuPoint;
  onClose: (restoreFocus?: boolean) => void;
  onCopy: () => void;
}) {
  const t = useMessages(messages);
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const menu = root.current;
    if (menu === null) return;
    const { width, height } = menu.getBoundingClientRect();
    // Keep all of the menu in view, including when the last row is right-clicked.
    menu.style.left = `${Math.max(0, Math.min(point.x, window.innerWidth - width))}px`;
    menu.style.top = `${Math.max(0, Math.min(point.y, window.innerHeight - height))}px`;
    menu.querySelector("button")?.focus({ preventScroll: true });

    const dismiss = () => onClose();
    const outside = (event: PointerEvent) => {
      if (!menu.contains(event.target as Node)) dismiss();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("scroll", dismiss, true);
    window.addEventListener("resize", dismiss);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("scroll", dismiss, true);
      window.removeEventListener("resize", dismiss);
    };
  }, [point, onClose]);

  return createPortal(
    <div
      ref={root}
      className="more-menu-popover prompt-copy-menu"
      role="menu"
      aria-label={t.copyPrompt}
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onClose(true);
        } else if (event.key === "Tab") {
          onClose(true);
        }
      }}
    >
      <button
        type="button"
        className="more-menu-item"
        role="menuitem"
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => {
          onClose(true);
          onCopy();
        }}
      >
        <PromptCopyIcon />
        {t.copyOriginal}
      </button>
    </div>,
    document.body,
  );
}

export function PromptCopyIcon() {
  return (
    <Icon size={14} stroke={1.8}>
      <rect x="8" y="8" width="12" height="12" rx="2" />
      <path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3" />
    </Icon>
  );
}
