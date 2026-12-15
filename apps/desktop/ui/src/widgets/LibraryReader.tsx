import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Activity, useEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { useApi, errorDetail } from "../api";
import { defineMessages, useMessages } from "../lib/i18n";
import { Icon } from "../shared/Icon";
import { isMac } from "../lib/platform";
import { LibraryFilter, LibrarySidebarToggle, useNarrowLibrary, useLibraryFocus } from "./LibraryControls";
import { libraryKeys, libraryFoldersQuery } from "../queries/library";
import { BrowseLibrary, libraryProject, type LibraryOrigin } from "./library-navigation";
import { useReadView } from "./ReadView";
import { LibraryEmpty, LibraryListSkeleton, LibraryUpdateFailure } from "./LibraryStates";
import { ProblemText } from "./ProblemText";
import { LibraryReading } from "./LibraryReading";
import { defaultReading } from "./LibraryDocument";
import type { MoreItem } from "../shared/MoreMenu";
import { TodayActions, useLibraryScope } from "./LibraryToday";
import { useProjectLibraryActions } from "./MarkdownLibrary";
import { ReadingHistory, readingHistory, useReadingSelection } from "./library-history";
import { LibraryTree } from "./LibraryTree";
import "./LibraryReader.css";

const messages = defineMessages(
  {
    title: "Markdown 会话库",
    back: (name: string) => `← 返回 ${name}`,
    backSettings: "← 返回设置",
    backHome: "← 返回首页",
    backProjects: "← 返回全部项目",
    conversationUnavailable:
      "没能读取当前会话的 Markdown 文件。请确认文件已生成且未被移动或删除，或从左侧选择其他会话。",
    failed: "无法读取会话库，请检查文件是否存在及读取权限。",
  },
  {
    title: "Markdown conversation library",
    back: (name: string) => `← Back to ${name}`,
    backSettings: "← Back to settings",
    backHome: "← Back to home",
    backProjects: "← Back to all projects",
    conversationUnavailable:
      "Couldn't read the current conversation's Markdown file. Check that it has been generated and hasn't been moved or deleted, or choose another conversation on the left.",
    failed: "Could not read the library. Check that the file exists and is readable.",
  },
);

export function LibraryHost({ children }: { children: ReactNode }) {
  const [origin, setOrigin] = useState<LibraryOrigin | null>(null);
  const [history] = useState(readingHistory);
  const trigger = useRef<HTMLElement | null>(null);
  return (
    <BrowseLibrary
      value={(source, button) => {
        trigger.current =
          button ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
        setOrigin(source);
      }}
    >
      <Activity mode={origin ? "hidden" : "visible"}>{children}</Activity>
      {origin && (
        <ReadingHistory value={history}>
          <LibraryReader
            origin={origin}
            close={() => {
              setOrigin(null);
              requestAnimationFrame(() => {
                // Resizing can hide the original header; prefer its visible equivalent.
                const entries = document.querySelectorAll<HTMLElement>(
                  `[data-library-entry="${origin.kind}"]`,
                );
                const visible = [...entries].find((entry) => entry.checkVisibility?.());
                const entry = visible ?? (trigger.current?.isConnected ? trigger.current : entries[0]);
                entry?.focus({ preventScroll: true });
              });
            }}
          />
        </ReadingHistory>
      )}
    </BrowseLibrary>
  );
}

function LibraryBack({
  origin,
  close,
  back,
}: {
  origin: LibraryOrigin;
  close: () => void;
  back: Ref<HTMLButtonElement>;
}) {
  const t = useMessages(messages);
  return (
    <button
      type="button"
      ref={back}
      onClick={close}
      aria-label={
        origin.kind === "project"
          ? t.back(origin.label)
          : { settings: t.backSettings, home: t.backHome, projects: t.backProjects }[origin.kind]
      }
    >
      <Icon>
        <path d="M20 12H4m7-7-7 7 7 7" />
      </Icon>
    </button>
  );
}

function LibraryReader({ origin, close }: { origin: LibraryOrigin; close: () => void }) {
  const api = useApi(),
    t = useMessages(messages),
    client = useQueryClient();
  const [options, setOptions] = useState(defaultReading);
  const project = libraryProject(origin);
  const scope = useLibraryScope(origin);
  const [fileItems, setFileItems] = useState<MoreItem[]>([]);
  const [filter, setFilter] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const clearFilter = () => {
    setFilter("");
    input.current?.focus();
  };
  const [rail, setRail] = useState<HTMLDivElement | null>(null);
  const [header, setHeader] = useState<HTMLDivElement | null>(null);
  const [hidden, setHidden] = useState(false);
  const query = useQuery(libraryFoldersQuery(api, origin.root, project, scope.since));
  const view = useReadView(query, {
    title: t.failed,
    reading: <LibraryListSkeleton />,
  });
  const { selected, identity, title, hasInitial, choose } = useReadingSelection(
    origin,
    scope.historyKey,
    scope.since !== null,
    view.ready ? view.data : undefined,
  );
  const [mobileBody, setMobileBody] = useState(hasInitial);
  const narrow = useNarrowLibrary();
  const filesHidden = narrow ? mobileBody && Boolean(selected || origin.selection) : hidden;
  const showFile = Boolean(selected) && (!narrow || filesHidden);
  const visibleItems = showFile ? fileItems : [];
  const actions = useProjectLibraryActions(project, visibleItems);
  const { reader, back } = useLibraryFocus(narrow, filesHidden);
  useEffect(() => {
    let cancelled = false;
    let stop: (() => void) | undefined;
    void api
      .onWindowFocused(() => void client.invalidateQueries({ queryKey: libraryKeys.all }))
      .then((unsubscribe) => {
        if (cancelled) unsubscribe();
        else stop = unsubscribe;
      });
    return () => {
      cancelled = true;
      stop?.();
    };
  }, [api, client]);
  function pick(path: string) {
    choose(path);
    setMobileBody(true);
  }
  const navigation = (
    <LibrarySidebarToggle
      expanded={!filesHidden}
      onClick={() => {
        if (narrow) setMobileBody(false);
        else setHidden(!hidden);
      }}
    />
  );
  return (
    <main ref={reader} className="library-reader" aria-label={t.title} data-hidden={filesHidden}>
      {isMac && <div className="library-titlebar" data-tauri-drag-region="" />}
      <header data-tauri-drag-region="">
        <LibraryBack origin={origin} close={close} back={back} />
        {!showFile && <strong>{t.title}</strong>}
        <div className="library-header-slot" ref={setHeader} hidden={!showFile} data-tauri-drag-region="" />
        {scope.since !== null ? (
          <TodayActions key={scope.since} since={scope.since} fileItems={visibleItems} />
        ) : (
          actions.menu
        )}
      </header>
      {scope.scope}
      {actions.feedback}
      <div className="library-panes">
        <aside className="library-files" inert={filesHidden}>
          <div className="library-files-content">
            <div className="library-result-slot" ref={setRail} />
            <LibraryFilter filter={filter} onChange={setFilter} input={input} onClear={clearFilter} />
            <div
              className="library-tree"
              onKeyDown={(event) => {
                if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
                const rows = Array.from(event.currentTarget.querySelectorAll("button")).filter(
                  (row) => row.checkVisibility?.() ?? true,
                );
                const index = rows.indexOf(event.target as HTMLButtonElement);
                if (index < 0) return;
                event.preventDefault();
                const next =
                  event.key === "Home"
                    ? 0
                    : event.key === "End"
                      ? rows.length - 1
                      : index + (event.key === "ArrowDown" ? 1 : -1);
                rows[Math.min(rows.length - 1, Math.max(0, next))]?.focus();
              }}
            >
              {view.ready && query.isError && (
                <LibraryUpdateFailure error={query.error} retry={query.refetch} />
              )}
              <LibraryTree
                key={scope.historyKey ?? "all"}
                {...{ view, origin, selected, pick }}
                filter={filter.trim()}
                clear={clearFilter}
              />
            </div>
          </div>
        </aside>
        <section className="library-reading-pane" inert={narrow && !filesHidden}>
          {selected ? (
            <LibraryReading
              key={identity}
              header={header}
              shareMenu={scope.since !== null || project !== null ? setFileItems : undefined}
              rail={filesHidden || narrow ? null : rail}
              root={origin.root}
              path={selected}
              identity={identity}
              title={title}
              navigation={navigation}
              options={options}
              update={setOptions}
            />
          ) : (
            <LibraryStart
              origin={origin}
              navigation={navigation}
              canChoose={view.ready && view.data.folders.length > 0}
            />
          )}
        </section>
      </div>
    </main>
  );
}

function LibraryStart({
  origin,
  navigation,
  canChoose,
}: {
  origin: LibraryOrigin;
  navigation: ReactNode;
  canChoose: boolean;
}) {
  const t = useMessages(messages);
  return (
    <>
      <div className="library-filebar">{navigation}</div>
      {origin.selection?.kind === "unavailable" ? (
        <div className="library-reading">
          <div className="library-prose">
            <ProblemText role="alert" detail={errorDetail(origin.selection.error)}>
              {t.conversationUnavailable}
            </ProblemText>
          </div>
        </div>
      ) : (
        canChoose && <LibraryEmpty kind="choose" />
      )}
    </>
  );
}
