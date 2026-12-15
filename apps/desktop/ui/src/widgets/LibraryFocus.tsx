import { useLayoutEffect, useRef, useState, type RefObject, type ReactNode } from "react";
import { defineMessages, useMessages } from "../lib/i18n";
import { Button } from "../shared/Button";
import { Icon } from "../shared/Icon";
import { LibraryTurnMenu } from "./LibraryTurnMenu";
import { Tooltip } from "../shared/Tooltip";
import { useShortcut } from "../shared/keyboard";
import { findOrigin } from "./library-resume";
import type { useLibraryOutline } from "./LibraryOutline";
import "./LibraryFocus.css";

const messages = defineMessages(
  {
    enter: "专注阅读",
    exit: "退出专注",
    next: "下一轮",
    prev: "上一轮",
    find: "在正文中查找",
    position: (n: number, total: number) => "第 " + n + " / " + total + " 轮",
  },
  {
    enter: "Focus reading",
    exit: "Exit focus",
    next: "Next turn",
    prev: "Previous turn",
    find: "Find in document",
    position: (n: number, total: number) => "Turn " + n + " / " + total,
  },
);

export function useReadingFocus(
  scroll: RefObject<HTMLDivElement | null>,
  header: HTMLElement | null,
  searching: boolean,
) {
  const [active, setActive] = useState(false);
  const restore = useRef<(() => void) | null>(null);
  function toggle() {
    if (!scroll.current) return;
    restore.current = findOrigin(scroll.current).restore;
    setActive(!active);
  }
  useLayoutEffect(() => {
    if (!restore.current) return;
    restore.current();
    restore.current = null;
    header?.querySelector<HTMLElement>("[data-focus-toggle]")?.focus({ preventScroll: true });
  });
  useShortcut(
    { key: "Escape" },
    active && !searching
      ? (event) => {
          if (event.repeat || document.querySelector('dialog[open],[role="menu"]')) return;
          event.preventDefault();
          toggle();
        }
      : null,
    "document",
  );
  return { active, toggle };
}

export function FocusTrigger({ toggle }: { toggle: () => void }) {
  const t = useMessages(messages);
  return (
    <Tooltip hint content={t.enter}>
      {(id) => (
        <Button
          small
          variant="ghost"
          data-focus-toggle=""
          data-icon-only=""
          aria-label={t.enter}
          aria-describedby={id}
          onClick={toggle}
        >
          <Icon>
            <path d="M9 4H4v5M15 4h5v5M4 15v5h5M20 15v5h-5" />
          </Icon>
        </Button>
      )}
    </Tooltip>
  );
}

export function LibraryFocusBar({
  title,
  exit,
  turns,
  search,
  find,
}: {
  title: string;
  exit: () => void;
  turns: ReturnType<typeof useLibraryOutline>["turns"];
  search: ReactNode;
  find: () => void;
}) {
  const t = useMessages(messages);
  return (
    <div className="library-focus-bar" data-library-focus="" data-tauri-drag-region="">
      <Button
        small
        variant="ghost"
        data-focus-toggle=""
        onClick={exit}
        icon={
          <Icon>
            <path d="M3 9h6V3 M15 3v6h6 M3 15h6v6 M15 21v-6h6" />
          </Icon>
        }
      >
        {t.exit}
      </Button>
      <strong>{title}</strong>
      {search}
      <div hidden={Boolean(search)}>
        {turns && (
          <div className="library-turn-step">
            <Button
              small
              variant="ghost"
              data-icon-only=""
              aria-label={t.prev}
              disabled={turns.current === 1}
              onClick={() => turns.move(-1)}
            >
              <Icon>
                <path d="m6 15 6-6 6 6" />
              </Icon>
            </Button>
            <LibraryTurnMenu turns={turns} label={t.position(turns.current, turns.count)} />
            <Button
              small
              variant="ghost"
              data-icon-only=""
              aria-label={t.next}
              disabled={turns.current === turns.count}
              onClick={() => turns.move(1)}
            >
              <Icon>
                <path d="m6 9 6 6 6-6" />
              </Icon>
            </Button>
          </div>
        )}
        <Button
          small
          variant="ghost"
          data-icon-only=""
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
      </div>
    </div>
  );
}
