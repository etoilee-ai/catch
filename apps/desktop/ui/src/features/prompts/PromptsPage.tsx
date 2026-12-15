import { WindowDragRegion } from "../../shared/WindowDragRegion";
import { useProjectLookup } from "../../shared/projectLabels";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { isConfirmedProject, useApi, errorDetail, failureSentence } from "../../api";
import type { MyPrompts, Prompt } from "../../api";
import { useLocale, useMessages } from "../../lib/i18n";
import { projectsQuery } from "../../queries/projects";
import { promptsQuery } from "../../queries/search";
import { useAgentName } from "../../widgets/agents";
import { FilterMenu } from "../../shared/FilterMenu";
import { ProjectSquare } from "../../shared/marks";
import { conversationPlace, type Place } from "../../shared/places";
import { SearchField } from "../../shared/SearchField";
import { SkeletonRows } from "../../shared/states";
import { ProblemText } from "../../widgets/ProblemText";
import type { SyncFailureInfo } from "../../widgets/SyncFailure";
import { Toast, useToast } from "../../shared/Toast";
import { promptCopyText } from "./copyText";
import { messages } from "./messages";
import { promptPattern } from "./PromptMatch";
import { PromptItem, type Item } from "./PromptItem";
import { PromptTabs, type PromptSection } from "./PromptTabs";
import { dayKey, dayLabel, sentAt } from "./when";
import "./PromptsPage.css";
import { useReadView } from "../../widgets/ReadView";

const ALL = "all";
const SECTION_KEY = "catch.prompts-section";
/** Rows drawn at first and added each time the end of the list comes into view. */
const PAGE = 200;

type Section = PromptSection;

function readSection(): Section {
  try {
    if (localStorage.getItem(SECTION_KEY) === "common") return "common";
  } catch {
    // The page can still open if storage is unavailable.
  }
  return ALL;
}

/**
 * 我的提示词 (PRD 复用提示词): everything the user sent agents, verbatim, by day, and 常用 — the
 * sentences they keep sending and the ones they marked — each ready to copy.
 */
export function PromptsPage({
  syncFailure,
  open,
}: {
  syncFailure: SyncFailureInfo | null;
  open: (source: Place) => void;
}) {
  const api = useApi();
  const t = useMessages(messages);
  const locale = useLocale();
  const agentName = useAgentName();
  const prompts = useQuery(promptsQuery(api));
  const projects = useQuery(projectsQuery(api));
  const projectOf = useProjectLookup(projects.data ?? []);
  const [preferredSection, setPreferredSection] = useState(readSection);
  const [project, setProject] = useState(ALL);
  const [search, setSearch] = useState("");
  const needle = search.trim();
  const pattern = useMemo(() => promptPattern(needle), [needle]);
  const [drawn, setDrawn] = useState(PAGE);
  const { notice, toast, busy, saving, copy, pin } = usePromptActions();
  const { scroll, openSource } = useSourceNavigation(open);

  const view = useReadView(prompts, {
    title: t.cannotRead,
    reading: <SkeletonRows count={6} label={t.reading} />,
    syncFailure,
  });
  if (!view.ready) return <PromptsReadState reading={prompts.isPending}>{view.shown}</PromptsReadState>;

  const commonCount = view.data.common.length;
  const section = commonCount === 0 ? ALL : preferredSection;
  const items = toItems(view.data, section, { t, locale, agentName, projectOf }, pattern);
  // A repeated sentence matches when any of its wordings does: expanding it shows them all.
  const matching = items.filter(({ item }) => !pattern || pattern.test(item.text));
  const shown = matching.filter(({ sentIn }) => project === ALL || sentIn.includes(project));
  const filtered = needle !== "" || project !== ALL;
  const ids = [...new Set(view.data.prompts.map((prompt) => prompt.project_id))];
  // Projects in the order the project list has them, unclassified last.
  const order = projects.data?.map((p) => p.id) ?? [];
  ids.sort((a, b) => (a === "" ? 1 : b === "" ? -1 : order.indexOf(a) - order.indexOf(b)));
  const projectOptions = [
    { value: ALL, label: t.allProjects, count: matching.length },
    ...ids.map((id) => ({
      value: id,
      label: projectOf(id).name,
      mark: <ProjectSquare color={projectOf(id).color} small />,
      count: matching.filter(({ sentIn }) => sentIn.includes(id)).length,
    })),
  ];
  const selectSection = (tab: Section) => {
    setPreferredSection(tab);
    setDrawn(PAGE);
    try {
      localStorage.setItem(SECTION_KEY, tab);
    } catch {
      // Switching tabs still works for this visit.
    }
  };
  const counted = ids.filter((id) => isConfirmedProject({ id })).length;

  return (
    <div className="prompts-page">
      <div className="prompts-scroll" ref={scroll}>
        <WindowDragRegion />
        <div className="prompts-content">
          <div className="prompts-heading">
            <h1 className="prompts-title">{t.title}</h1>
            <span className="prompts-total">{t.total(view.data.prompts.length, counted)}</span>
          </div>
          <div className="prompts-filters">
            <SearchField
              label={t.search}
              placeholder={t.searchPlaceholder}
              value={search}
              onChange={setSearch}
            />
            <FilterMenu
              options={projectOptions}
              value={project}
              onChange={setProject}
              searchLabel={t.findProject}
            />
          </div>
          {filtered && (
            <p className="prompts-count">
              <span>{t.count(shown.length)}</span>
              <button
                type="button"
                className="prompt-link"
                onClick={() => {
                  setSearch("");
                  setProject(ALL);
                }}
              >
                {t.clearFilters}
              </button>
            </p>
          )}
          {notice !== null && <PromptsNotice notice={notice} />}
          <PromptTabs data={view.data} section={section} onChange={selectSection} />
          {shown.length === 0 ? (
            <Empty
              section={section}
              query={needle === "" ? null : search.trim()}
              // A project empties a section only when the section holds something elsewhere.
              inProject={project !== ALL && items.length > 0}
            />
          ) : (
            <Groups
              shown={shown.slice(0, drawn)}
              byDay={section === "all"}
              more={shown.length > drawn ? () => setDrawn(drawn + PAGE) : null}
              render={(item) => (
                <PromptItem
                  key={item.key}
                  item={item}
                  pattern={pattern}
                  busy={busy}
                  saving={saving === item.key}
                  onPin={pin}
                  onCopy={copy}
                  copyNotice={toast?.row === item.key ? toast.message : null}
                  onOpen={openSource}
                />
              )}
            />
          )}
        </div>
      </div>
      <Toast message={toast?.message ?? null} announceOnly={toast?.row !== undefined} />
    </div>
  );
}

function PromptsReadState({ reading, children }: { reading: boolean; children: ReactNode }) {
  return (
    <div className="prompts-page">
      <div className="prompts-scroll">
        <WindowDragRegion />
        {reading ? <div className="prompts-content">{children}</div> : children}
      </div>
    </div>
  );
}

function useSourceNavigation(open: (source: Place) => void) {
  const savedScroll = useRef(0);
  const returnFocus = useRef<HTMLButtonElement>(null);
  const scroll = useCallback((list: HTMLDivElement | null) => {
    // Activity detaches the ref before hiding the list and reattaches it when shown again.
    if (!list) return;
    list.scrollTop = savedScroll.current;
    const button = returnFocus.current;
    returnFocus.current = null;
    if (button) {
      const target = button.isConnected ? button : list.querySelector<HTMLInputElement>("input[type=search]");
      target?.focus({ preventScroll: true });
    }
    return () => {
      savedScroll.current = list.scrollTop;
    };
  }, []);
  const openSource = (source: Place, button: HTMLButtonElement) => {
    returnFocus.current = button;
    open(source);
  };
  return { scroll, openSource };
}

/** Why the last copy or change of 常用 failed, and the failure itself for 「详情」. */
type Notice = { text: string; error: unknown };

function PromptsNotice({ notice }: { notice: Notice }) {
  return (
    <ProblemText className="prompts-notice" role="alert" detail={errorDetail(notice.error)}>
      {notice.text}
    </ProblemText>
  );
}

function usePromptActions() {
  const api = useApi();
  const t = useMessages(messages);
  const locale = useLocale();
  // The outcome of the last copy or change of 常用, when it failed.
  const [notice, setNotice] = useState<Notice | null>(null);
  const copyRequest = useRef(0);
  const { toast, flash } = useToast<{ message: string; row?: string }>();
  const change = useMutation({
    mutationFn: ({ sentence, common }: { key: string; sentence: string; common: boolean }) =>
      api.setPromptCommon(sentence, common),
    onSuccess: (_, { common }) => flash({ message: common ? t.pinned : t.unpinned }),
    onError: (error) => setNotice({ text: failureSentence(t.cannotChange, error, locale), error }),
  });
  const copy = (item: Item, original = false) => {
    const request = ++copyRequest.current;
    setNotice(null);
    api.copyText(original ? item.text : promptCopyText(item.text)).then(
      () => {
        void api.track({ event: "context_copied", what: "prompt" });
        if (request === copyRequest.current) {
          flash({ row: item.key, message: original ? t.copiedOriginal : t.copied });
        }
      },
      (error: unknown) => {
        if (request === copyRequest.current)
          setNotice({ text: failureSentence(t.cannotCopy, error, locale), error });
      },
    );
  };
  const pin = (item: Item) => {
    setNotice(null);
    change.mutate({ key: item.key, sentence: item.sentence, common: !item.common });
  };
  return {
    notice,
    toast,
    busy: change.isPending,
    saving: change.isPending ? change.variables.key : null,
    copy,
    pin,
  };
}

function promptPlace(prompt: Prompt) {
  return conversationPlace(prompt, { kind: "prompt", recordId: prompt.record_id, text: prompt.text });
}

interface Listed {
  item: Item;
  /** The projects it was sent in, for the project filter. */
  sentIn: string[];
  /** The day it was sent, for 全部's groups. */
  day: { key: string; at: number | null };
}

function toItems(
  data: MyPrompts,
  section: Section,
  {
    t,
    locale,
    agentName,
    projectOf,
  }: {
    t: (typeof messages)["zh"];
    locale: ReturnType<typeof useLocale>;
    agentName: (id: string) => string;
    projectOf: (id: string) => { name: string; color: string | null };
  },
  pattern?: RegExp,
): Listed[] {
  if (section === "all") {
    return data.prompts.map((prompt) => ({
      item: {
        key: `${prompt.agent}:${prompt.session_id}:${prompt.record_id}`,
        text: prompt.text,
        meta: t.sent(projectOf(prompt.project_id).name, agentName(prompt.agent), sentAt(prompt.at, locale)),
        source: promptPlace(prompt),
        projectColor: projectOf(prompt.project_id).color,
        variants: [],
        sentence: prompt.sentence,
        common: prompt.common,
      },
      sentIn: [prompt.project_id],
      day: { key: dayKey(prompt.at), at: prompt.at },
    }));
  }
  // Prompts arrive newest first. For a repeated sentence, open the newest use of the wording
  // shown on the row, which may differ from the newest use of one of its variants.
  const wordings = new Map<string, string>();
  for (const entry of data.common) {
    if (entry.kind !== "repeated") continue;
    const match =
      pattern && !pattern.test(entry.text) ? entry.variants.find((v) => pattern.test(v)) : undefined;
    wordings.set(entry.sentence, match ?? entry.text);
  }
  const sources = new Map<string, Place>();
  for (const prompt of data.prompts) {
    if (wordings.get(prompt.sentence) === prompt.text && !sources.has(prompt.sentence)) {
      sources.set(prompt.sentence, promptPlace(prompt));
    }
  }
  return data.common.map((entry) => {
    if (entry.kind === "repeated") {
      const text = wordings.get(entry.sentence)!;
      return {
        item: {
          key: `repeated:${entry.sentence}`,
          text,
          variant: text !== entry.text,
          meta: t.lastSent(
            sentAt(entry.last_at, locale, true),
            entry.project_ids.map((id) => projectOf(id).name),
          ),
          source: sources.get(entry.sentence),
          commonReason: { label: t.times(entry.count), tip: t.timesTip(entry.count) },
          variants:
            text === entry.text ? entry.variants : [entry.text, ...entry.variants.filter((v) => v !== text)],
          sentence: entry.sentence,
          common: true,
        },
        sentIn: entry.project_ids,
        day: { key: "", at: entry.last_at },
      };
    }
    const { prompt } = entry;
    return {
      item: {
        key: `marked:${prompt.sentence}`,
        text: prompt.text,
        meta: t.sent(
          projectOf(prompt.project_id).name,
          agentName(prompt.agent),
          sentAt(prompt.at, locale, true),
        ),
        source: promptPlace(prompt),
        commonReason: { label: t.marked, tip: t.markedTip },
        variants: [],
        sentence: prompt.sentence,
        common: true,
      },
      sentIn: [prompt.project_id],
      day: { key: "", at: prompt.at },
    };
  });
}

/** 全部 by the day each prompt was sent; 常用 as one list. */
function Groups({
  shown,
  byDay,
  more,
  render,
}: {
  shown: Listed[];
  byDay: boolean;
  more: (() => void) | null;
  render: (item: Item) => ReactNode;
}) {
  const t = useMessages(messages);
  const locale = useLocale();
  if (!byDay) {
    return (
      <>
        <ul className="prompts-list">{shown.map(({ item }) => render(item))}</ul>
        {more !== null && <MoreOnView onView={more} />}
      </>
    );
  }
  const days: { key: string; at: number | null; items: Item[] }[] = [];
  for (const { item, day } of shown) {
    const last = days.at(-1);
    if (last?.key === day.key) last.items.push(item);
    else days.push({ key: day.key, at: day.at, items: [item] });
  }
  return (
    <>
      {days.map((day) => {
        const label = day.at === null ? t.earlier : dayLabel(day.at, locale);
        return (
          <section key={day.key} className="prompts-day" aria-label={label}>
            <h2 className="prompts-day-label">{label}</h2>
            <ul className="prompts-list" data-grouped>
              {day.items.map(render)}
            </ul>
          </section>
        );
      })}
      {more !== null && <MoreOnView onView={more} />}
    </>
  );
}

/**
 * Draws more rows once the end of the list scrolls into view, so a long history opens at once.
 * Without an IntersectionObserver (tests) nothing would call it, so the rest is drawn straight away.
 */
function MoreOnView({ onView }: { onView: () => void }) {
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") {
      onView();
      return;
    }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) onView();
    });
    if (end.current !== null) observer.observe(end.current);
    return () => observer.disconnect();
  }, [onView]);
  return <div ref={end} className="prompts-more" />;
}

function Empty({
  section,
  query,
  inProject,
}: {
  section: Section;
  query: string | null;
  inProject: boolean;
}) {
  const t = useMessages(messages);
  const [title, hint] =
    query !== null
      ? [t.noMatch(query), section === "all" ? t.noMatchAll : t.noMatchCommon]
      : section === "common"
        ? [t.noCommonInProject, null]
        : inProject
          ? [t.noneInProject, null]
          : [t.noneYet, t.noneYetHint];
  return (
    <div className="prompts-empty">
      <p className="prompts-empty-title">{title}</p>
      {hint !== null && <p className="prompts-empty-hint">{hint}</p>}
    </div>
  );
}
