import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { WindowDragRegion } from "../../../shared/WindowDragRegion";
import { useMessages } from "../../../lib/i18n";
import { FilterMenu } from "../../../shared/FilterMenu";
import { SegmentedControl } from "../../../shared/SegmentedControl";
import { messages } from "./messages";
import type { Questions } from "./reading";
import type { TranscriptMode } from "./transcriptRows";

export interface HeaderSlots {
  header?: ReactNode;
  headerNavigation?: ReactNode;
  headerActions?: ReactNode;
}

interface ReadingModeProps {
  mode: TranscriptMode;
  questions: Questions;
  child: boolean;
}

function useModeMenu(handoff: boolean) {
  const actions = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const tabs = useRef<HTMLDivElement>(null);
  const transferFocus = useRef(false);
  const [collapsed, setCollapsed] = useState(false);

  useLayoutEffect(() => {
    if (handoff) return;
    const group = actions.current;
    const header = group?.parentElement;
    const full = tabs.current;
    if (!header || !group || !full || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      const style = getComputedStyle(header);
      // The single-pane grid gives reading controls a separate row below navigation.
      const available =
        header.getBoundingClientRect().width -
        parseFloat(style.paddingLeft) -
        parseFloat(style.paddingRight) -
        parseFloat(style.columnGap);
      const required = full.getBoundingClientRect().width + group.getBoundingClientRect().width;
      const next = style.display === "flex" && required > available;
      if (next === collapsed) return;
      transferFocus.current = root.current?.contains(document.activeElement) ?? false;
      setCollapsed(next);
    };
    measure();
    const observer = new ResizeObserver(measure);
    for (const element of [header, full, group]) observer.observe(element);
    return () => observer.disconnect();
  }, [handoff, collapsed]);

  useLayoutEffect(() => {
    if (!transferFocus.current) return;
    transferFocus.current = false;
    const target = collapsed ? '[aria-haspopup="menu"]' : '[role="radio"][aria-checked="true"]';
    root.current?.querySelector<HTMLButtonElement>(target)?.focus({ preventScroll: true });
  }, [collapsed]);

  return { actions, root, tabs, collapsed };
}

function ConversationMode({
  reading,
  layout,
}: {
  reading: ReadingModeProps;
  layout: Omit<ReturnType<typeof useModeMenu>, "actions">;
}) {
  const t = useMessages(messages);
  const { mode, questions, child } = reading;
  const { root, tabs, collapsed } = layout;
  const hint = questions.active ? t.backToQuestion : undefined;
  const options = [
    { value: "all", label: t.everything },
    { value: "compact", label: t.compact },
    ...(child ? [] : [{ value: "mine" as const, label: t.onlyMine, hint }]),
  ] as const;
  return (
    <div className="conversation-header-mode" ref={root}>
      <div className="conversation-mode-tabs" ref={tabs} inert={collapsed}>
        <SegmentedControl
          size="small"
          label={t.show}
          value={mode}
          onChange={questions.change}
          options={options}
        />
      </div>
      {collapsed && (
        <FilterMenu choiceLabel={t.show} value={mode} onChange={questions.change} options={options} />
      )}
    </div>
  );
}

export function ConversationHeader({
  headerNavigation,
  header,
  headerActions,
  close,
  children,
  handoff,
  reading,
}: HeaderSlots & {
  handoff: boolean;
  reading: ReadingModeProps;
  close: ReactNode;
  children: ReactNode;
}) {
  const { actions, ...layout } = useModeMenu(handoff);
  return (
    <header className="pane-header conversation-header" data-handoff={handoff || undefined}>
      {headerNavigation}
      {!reading.child && header}
      {!handoff && <ConversationMode reading={reading} layout={layout} />}
      <div className="conversation-header-actions" ref={actions}>
        {children && <div className="conversation-resume">{children}</div>}
        {headerActions}
        {close}
      </div>
      <WindowDragRegion size="toolbar" />
    </header>
  );
}
