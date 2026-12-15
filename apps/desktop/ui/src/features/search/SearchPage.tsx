import { BodyExcerpt } from "../../shared/BodyExcerpt";
import { ArtifactPreviewPane } from "../../widgets/ArtifactPreviewPane";
import { useConversationNavigation, usePreviewFocus } from "../../widgets/previewNavigation";
import { previewMessages } from "../../widgets/artifactPreviewMessages";
import { moveFocus, useShortcut } from "../../shared/keyboard";
import { useProjectLookup } from "../../shared/projectLabels";
import { keepPreviousData, useQuery, type UseQueryResult } from "@tanstack/react-query";
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import { useApi } from "../../api";
import type { SearchResults } from "../../api";
import { useCalendarDay } from "../../lib/calendarDay";
import { formatMessageTime } from "../../lib/messageTime";
import { formatTime } from "../../lib/format";
import { useLocale, useMessages } from "../../lib/i18n";
import { syncStateQuery } from "../../queries/app";
import { projectsQuery } from "../../queries/projects";
import { searchQuery } from "../../queries/search";
import { sourceHealthQuery } from "../../queries/sources";
import { useAgentName } from "../../widgets/agents";
import { conversationPlace, searchPromptSource, type Place } from "../../shared/places";
import { ProjectSquare } from "../../shared/marks";
import { RowButton } from "../../shared/RowButton";
import { SearchField } from "../../shared/SearchField";
import { SkeletonRows } from "../../shared/states";
import type { SyncFailureInfo } from "../../widgets/SyncFailure";
import { Highlighted } from "../../shared/Highlighted";
import { messages } from "./messages";
import "./SearchPage.css";
import { useReadView } from "../../widgets/ReadView";

/** Typing pauses this long before a search runs, so each word is searched once. */
const PAUSE_MS = 200;
const PREVIEW_LIMIT = 3;
const CATEGORIES = ["all", "projects", "artifacts", "conversations", "prompts"] as const;
type Category = (typeof CATEGORIES)[number];
type ResultCategory = Exclude<Category, "all">;

/**
 * Finds conversation titles, the user's words, artifact names and project names (PRD FR-12).
 */
export function SearchPage({
  syncFailure,
  open,
}: {
  syncFailure: SyncFailureInfo | null;
  open: (place: Place) => void;
}) {
  const api = useApi();
  const t = useMessages(messages);
  const [text, setText] = useState("");
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<Category>("all");
  const term = text.trim();
  const scroll = useRef<HTMLDivElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const { attachList, openConversation } = useConversationNavigation(scroll, searchInput, open);
  const openedFrom = useRef<{ trigger: HTMLButtonElement; scrollTop: number } | null>(null);
  const [path, setPath] = useState<string | null>(null);
  const projects = useQuery({ ...projectsQuery(api), enabled: path !== null });
  const projectOf = useProjectLookup(projects.data ?? []);
  const labels = useMessages(previewMessages);
  const categoryButtons = useRef<Partial<Record<Category, HTMLButtonElement | null>>>({});
  useEffect(() => {
    if (term === query) return;
    const timer = setTimeout(() => {
      setQuery(term);
      if (scroll.current !== null) scroll.current.scrollTop = 0;
    }, PAUSE_MS);
    return () => clearTimeout(timer);
  }, [term, query]);
  // Document bodies are searched for every category, so 全部 previews them too and switching
  // categories reuses the same results.
  const results = useQuery({
    ...searchQuery(api, query, true),
    // The last results stay while the next word is searched, instead of flashing away.
    placeholderData: keepPreviousData,
  });

  const selected = results.data?.artifacts.find((hit) => hit.path === path);
  usePreviewFocus(!!selected, openedFrom, scroll, searchInput);
  useShortcut(
    { key: "Escape" },
    selected
      ? (event) => {
          if (document.querySelector("dialog[open]")) return;
          event.preventDefault();
          setPath(null);
        }
      : null,
  );
  function selectCategory(choice: Category) {
    if (choice === category) return;
    openedFrom.current = null;
    setPath(null);
    setCategory(choice);
    if (scroll.current !== null) scroll.current.scrollTop = 0;
  }

  return (
    <div
      className="search-page"
      onKeyDown={(event) => {
        if (term === query && !results.isPlaceholderData && !selected) {
          navigateResults(event, searchInput.current);
        }
      }}
    >
      <div className="search-header">
        <div className="search-column">
          <h1 className="visually-hidden">{t.title}</h1>
          {/* The page opens to type into, from the rail or ⌘K. */}
          <SearchField
            prominent
            autoFocus
            label={t.field}
            placeholder={t.placeholder}
            value={text}
            inputRef={searchInput}
            onChange={(value) => {
              openedFrom.current = null;
              setPath(null);
              setText(value);
            }}
            busy={
              query !== "" && term !== "" && (results.isPlaceholderData || term !== query)
                ? t.searchingFor(term)
                : undefined
            }
          />
          <div className="search-categories" role="group" aria-label={t.categories}>
            {CATEGORIES.map((choice) => (
              <button
                key={choice}
                type="button"
                className="search-category"
                aria-pressed={category === choice}
                ref={(button) => {
                  categoryButtons.current[choice] = button;
                }}
                onClick={() => selectCategory(choice)}
              >
                {t[choice]}
              </button>
            ))}
          </div>
        </div>
      </div>
      <div className="search-layout" data-preview={selected ? true : undefined}>
        <div className="search-scroll" ref={attachList}>
          <div className="search-column search-content">
            {query !== "" && (
              <Results
                query={query}
                category={category}
                results={results}
                syncFailure={syncFailure}
                open={open}
                selectedPath={selected?.path}
                onPreview={
                  term !== query || results.isPlaceholderData
                    ? undefined
                    : (hit, trigger) => {
                        openedFrom.current = { trigger, scrollTop: scroll.current?.scrollTop ?? 0 };
                        setPath(hit.path);
                      }
                }
                onViewMore={(choice) => {
                  selectCategory(choice);
                  categoryButtons.current[choice]?.focus();
                }}
              />
            )}
          </div>
        </div>
        {selected && (
          <div className="search-preview">
            <ArtifactPreviewPane
              key={selected.path}
              artifact={{ ...selected, title: selected.name }}
              project={projectOf(selected.project_id)}
              conversation={labels.openLinkedConversation}
              fromArtifacts
              onOpenConversation={(trigger, write) => openConversation(write ?? selected, trigger)}
              onClose={() => setPath(null)}
            />
          </div>
        )}
      </div>
      {!selected && <div className="search-column search-keys">{t.keyboard}</div>}
    </div>
  );
}

function navigateResults(event: KeyboardEvent<HTMLDivElement>, input: HTMLInputElement | null) {
  const target = event.target;
  if (!(target instanceof HTMLElement) || event.nativeEvent.isComposing || event.defaultPrevented) return;
  const items = ".search-list button:enabled";
  if (target === input) {
    if (event.key === "ArrowDown") moveFocus(event, items);
  } else if (target.matches(items)) {
    if (event.key === "Escape") {
      event.preventDefault();
      input?.focus();
    } else moveFocus(event, items);
  }
}

type SearchFile = SearchResults["artifacts"][number];
function Results({
  query,
  category,
  results,
  syncFailure,
  open,
  selectedPath,
  onPreview,
  onViewMore,
}: {
  query: string;
  category: Category;
  results: UseQueryResult<SearchResults>;
  syncFailure: SyncFailureInfo | null;
  open: (place: Place) => void;
  selectedPath?: string;
  onPreview?: (hit: SearchFile, trigger: HTMLButtonElement) => void;
  onViewMore: (category: ResultCategory) => void;
}) {
  const t = useMessages(messages);
  const api = useApi();
  const coverage = useCoverage();
  // A result's place in its section, counted from 1, says whether search finds the right thing first.
  const openAt = (rank: number) => (place: Place) => {
    void api.track({ event: "search_result_opened", rank });
    open(place);
  };
  const view = useReadView(results, {
    title: t.cannotSearch,
    reading: <SkeletonRows count={4} label={t.searching} />,
    syncFailure,
  });
  if (!view.ready) return view.shown;
  const data = view.data;
  // The previous word's results stay while this one is searched; they say nothing about this word.
  const updating = results.isPlaceholderData;
  const { conversations, prompts, artifacts, projects, left_out: leftOut } = data;
  const showAll = category === "all";
  const count = showAll
    ? conversations.length + prompts.length + artifacts.length + projects.length
    : data[category].length;
  if (count === 0 && updating) return <SkeletonRows count={4} label={t.searching} />;
  if (count === 0) {
    const leftOutCount = showAll
      ? leftOut.conversations + leftOut.prompts + leftOut.artifacts + leftOut.projects
      : leftOut[category];
    return (
      <div className="search-none">
        {/* Only words left out make 没有说过 untrue; names left out are still pointed out. */}
        <h2 className="search-none-title">
          {(showAll || category === "prompts") && coverage.complete && leftOut.prompts === 0
            ? t.neverSaid(query)
            : t.nothingFound(query)}
        </h2>
        <p className="search-none-where">{showAll ? t.searchedWhere : t.searchedCategory(t[category])}</p>
        {coverage.note !== undefined && <p className="search-none-incomplete">{coverage.note}</p>}
        {leftOutCount > 0 && <p className="search-none-incomplete">{t.leftOut(leftOutCount)}</p>}
      </div>
    );
  }
  const visible = (choice: ResultCategory) => (showAll || category === choice) && data[choice].length > 0;
  const limit = showAll ? PREVIEW_LIMIT : undefined;
  const viewMore = (choice: ResultCategory) =>
    showAll && data[choice].length > PREVIEW_LIMIT ? () => onViewMore(choice) : undefined;
  const limitNote = (choice: keyof SearchResults["truncated"]) =>
    category === choice && data.truncated[choice] ? t.recentLimit(data[choice].length) : undefined;

  return (
    <div className="search-results" aria-busy={results.isFetching} data-stale={updating || undefined}>
      {visible("projects") && (
        <Section title={t.projects} onViewMore={viewMore("projects")}>
          {projects.slice(0, limit).map((hit, index) => (
            <li key={hit.project.id}>
              <RowButton
                current={false}
                onClick={() => openAt(index + 1)({ page: "projects", projectId: hit.project.id })}
              >
                <ProjectSquare color={hit.project.color} />
                <span className="search-hit">
                  <span className="search-hit-text">
                    <Highlighted text={hit.project.name} ranges={hit.highlights} />
                  </span>
                  <span className="search-hit-meta">{t.conversationCount(hit.project.session_count)}</span>
                </span>
              </RowButton>
            </li>
          ))}
        </Section>
      )}
      {visible("artifacts") && (
        <Section title={t.artifacts} limitNote={limitNote("artifacts")} onViewMore={viewMore("artifacts")}>
          {artifacts.slice(0, limit).map((hit, index) => (
            <ArtifactRow
              key={hit.path}
              hit={hit}
              selected={selectedPath === hit.path}
              preview={
                onPreview &&
                ((trigger) => {
                  onPreview(hit, trigger);
                  void api.track({ event: "search_result_opened", rank: index + 1 });
                })
              }
            />
          ))}
        </Section>
      )}
      {visible("conversations") && (
        <Section
          title={t.conversations}
          limitNote={limitNote("conversations")}
          onViewMore={viewMore("conversations")}
        >
          {conversations.slice(0, limit).map((hit, index) => (
            <ConversationResultRow
              key={`${hit.session.agent}:${hit.session.session_id}`}
              hit={hit}
              kind="title"
              open={openAt(index + 1)}
            />
          ))}
        </Section>
      )}
      {visible("prompts") && (
        <Section title={t.prompts} limitNote={limitNote("prompts")} onViewMore={viewMore("prompts")}>
          {prompts.slice(0, limit).map((hit, index) => (
            <ConversationResultRow
              key={`${hit.session.agent}:${hit.session.session_id}:${hit.at}:${hit.snippet}`}
              hit={hit}
              kind="message"
              open={openAt(index + 1)}
            />
          ))}
        </Section>
      )}
    </div>
  );
}

function Section({
  title,
  limitNote,
  onViewMore,
  children,
}: {
  title: string;
  limitNote?: string;
  onViewMore?: () => void;
  children: ReactNode;
}) {
  const t = useMessages(messages);
  return (
    <section className="search-section">
      <h2 className="search-section-title">{title}</h2>
      {limitNote !== undefined && <p className="search-section-limit">{limitNote}</p>}
      <ul className="search-list" aria-label={title}>
        {children}
      </ul>
      {onViewMore !== undefined && (
        <button
          type="button"
          className="search-view-more"
          aria-label={t.viewMoreIn(title)}
          onClick={onViewMore}
        >
          {t.viewMore}
        </button>
      )}
    </section>
  );
}

/**
 * Whether an empty search covered every source: a finished sync read them all, as their health
 * confirms. Otherwise it says, when it knows, why there may be more: the last sync did not finish,
 * or it could not read some sources, counted from their health. The banner above the page gives the
 * reason. What search leaves out on purpose, the results count themselves.
 */
function useCoverage(): { complete: boolean; note: string | undefined } {
  const api = useApi();
  const t = useMessages(messages);
  const sync = useQuery(syncStateQuery(api)).data;
  const health = useQuery(sourceHealthQuery(api));
  const unreadable = (health.data ?? []).reduce((count, source) => count + source.unreadable.length, 0);
  const complete =
    sync?.state === "synced" && health.data !== undefined && !health.isError && unreadable === 0;
  if (sync?.state === "failed") {
    return { complete, note: t.syncUnfinished };
  }
  return { complete, note: unreadable > 0 ? t.unreadable(unreadable) : undefined };
}

/** The project's name as the user sees it in lists; `""` is the unclassified conversations. */
function useProjectName(): (id: string) => string {
  const api = useApi();
  const projects = useQuery(projectsQuery(api)).data ?? [];
  const projectOf = useProjectLookup(projects);
  return (id) => projectOf(id).name;
}

function ConversationResultRow({
  hit,
  kind,
  open,
}: {
  hit: SearchResults["conversations"][number];
  kind: "title" | "message";
  open: (place: Place) => void;
}) {
  const t = useMessages(messages);
  const locale = useLocale();
  const agentName = useAgentName();
  const projectName = useProjectName();
  const now = useCalendarDay();
  return (
    <li>
      <RowButton
        current={false}
        onClick={() =>
          open(conversationPlace(hit.session, searchPromptSource(hit.source), { revealInList: true }))
        }
      >
        <span className="search-hit">
          <span className="search-hit-text">
            <Highlighted text={hit.snippet} ranges={hit.highlights} />
          </span>
          <span className="search-hit-meta">
            {t.promptMeta(
              projectName(hit.session.project_id),
              agentName(hit.session.agent),
              kind === "message" ? formatMessageTime(hit.at, locale, now) : formatTime(hit.at, locale),
            )}
          </span>
        </span>
      </RowButton>
    </li>
  );
}

function ArtifactRow({
  hit,
  selected,
  preview,
}: {
  hit: SearchFile;
  selected: boolean;
  preview?: (trigger: HTMLButtonElement) => void;
}) {
  const t = useMessages(messages);
  const locale = useLocale();
  const projectName = useProjectName();
  return (
    <li>
      <RowButton
        current={selected}
        disabled={!preview}
        title={hit.path}
        onClick={(event) => preview?.(event.currentTarget)}
      >
        <span className="search-hit">
          <span className="search-hit-text">
            <Highlighted text={hit.name} ranges={hit.highlights} />
          </span>
          {hit.body != null && <BodyExcerpt body={hit.body} />}
          <span className="search-hit-meta">
            {t.artifactMeta(t[hit.kind], projectName(hit.project_id), formatTime(hit.written_at, locale))}
            {hit.missing && ` · ${t.missing}`}
          </span>
        </span>
      </RowButton>
    </li>
  );
}
