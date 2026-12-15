import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";

import { useApi, pendingProjectId, type Project } from "../api";
import { useMessages } from "../lib/i18n";
import { isMac } from "../lib/platform";
import { projectsQuery } from "../queries/projects";
import { BrandMark, brandName } from "../shared/brand";
import { Button } from "../shared/Button";
import { Icon } from "../shared/Icon";
import { AllProjectsSquare, ProjectSquare } from "../shared/marks";
import type { Place, SettingsSection } from "../shared/places";
import { useProjectLabel } from "../shared/projectLabels";
import { RowButton } from "../shared/RowButton";
import { SkeletonBlock } from "../shared/states";
import type { PendingUpdate } from "../features/settings/useAppUpdates";
import { AgentEntry } from "./AgentEntry";
import { messages } from "./messages";
import type { PageId } from "./pages";

/**
 * Where the window's traffic lights sit on macOS, which draws no title bar over the rail; dragging it
 * moves the window. Other systems keep their own title bar, so the rail starts at the brand.
 */
export function TitleBarSpace() {
  return isMac ? <div className="rail-titlebar" data-tauri-drag-region /> : null;
}

/**
 * The left column every page but settings shares (the design's rail): the brand, the search box,
 * home, the projects — every project, each project, unclassified conversations last — artifacts
 * and prompts, then settings and the Agents Catch reads at the foot.
 */
export function Rail({
  current,
  place,
  unreadUpdate,
  pendingUpdate,
  onUpdate,
  onNavigate,
  onOpen,
}: {
  current: PageId;
  place: Place | null;
  unreadUpdate: boolean;
  pendingUpdate: PendingUpdate | null;
  onUpdate: () => void;
  onNavigate: (page: PageId) => void;
  onOpen: (place: Place) => void;
}) {
  const api = useApi();
  const t = useMessages(messages);
  const projectsRead = useQuery(projectsQuery(api));
  const projects = projectsRead.data ?? [];
  const projectLabel = useProjectLabel(projects);
  const shownProject =
    current === "projects" ? (place?.page === "projects" ? place.projectId : null) : undefined;
  const row = (
    key: string,
    isCurrent: boolean,
    onClick: () => void,
    mark: ReactNode,
    label: string,
    title?: string,
  ) => (
    <li key={key}>
      <RowButton current={isCurrent} onClick={onClick} title={title}>
        {mark}
        <span className="row-label">{label}</span>
      </RowButton>
    </li>
  );
  const projectRow = (project: Project) =>
    row(
      `project:${project.id}`,
      shownProject === project.id,
      () => onOpen({ page: "projects", projectId: project.id, fromList: true }),
      <ProjectSquare color={project.color} />,
      project.id === pendingProjectId
        ? t.withCount(projectLabel(project), project.session_count)
        : projectLabel(project),
      project.id === pendingProjectId ? undefined : project.id || undefined,
    );
  return (
    <div className="rail">
      <TitleBarSpace />
      <div className="rail-brand">
        <BrandMark />
        {brandName}
      </div>
      <button
        type="button"
        className="rail-search"
        aria-label={t.search}
        onClick={() => onNavigate("search")}
      >
        <Icon size={13} stroke={2}>
          <circle cx="11" cy="11" r="7" />
          <path d="M20 20l-3.5-3.5" />
        </Icon>
        <span className="rail-search-label">{t.search}</span>
        <kbd>{isMac ? "⌘K" : "Ctrl K"}</kbd>
      </button>
      <nav className="rail-pages rail-pages-main" aria-label={t.pages}>
        <ul>
          {row(
            "home",
            current === "home",
            () => onNavigate("home"),
            <Icon>
              <path d="M4 11l8-6 8 6v8H4z" />
            </Icon>,
            t.home,
          )}
        </ul>
        <div className="rail-divider" />
        <span id="rail-projects" className="rail-label">
          {t.projects}
        </span>
        <ul className="rail-projects" aria-labelledby="rail-projects">
          {row(
            "all",
            shownProject === null,
            () => onOpen({ page: "projects", projectId: null }),
            <AllProjectsSquare />,
            t.allProjects,
          )}
          {projectsRead.isPending && <ProjectRowsReading label={t.readingProjects} />}
          {projects.filter((project) => project.id !== "").map(projectRow)}
          {projects.filter((project) => project.id === "").map(projectRow)}
        </ul>
        <div className="rail-divider" />
        <ul>
          {row(
            "artifacts",
            current === "artifacts",
            () => onNavigate("artifacts"),
            <Icon>
              <path d="M6 3h8l4 4v14H6zM14 3v4h4" />
            </Icon>,
            t.artifacts,
          )}
          {row(
            "prompts",
            current === "prompts",
            () => onNavigate("prompts"),
            <Icon>
              <path d="M5 5h14v10H9l-4 4z" />
            </Icon>,
            t.prompts,
          )}
        </ul>
      </nav>
      <RailFoot
        unreadUpdate={unreadUpdate}
        pendingUpdate={pendingUpdate}
        onUpdate={onUpdate}
        onNavigate={onNavigate}
        onOpen={onOpen}
      />
    </div>
  );
}

/** The rail's foot: a pending update's row above the settings button and the Agents Catch reads. */
function RailFoot({
  unreadUpdate,
  pendingUpdate,
  onUpdate,
  onNavigate,
  onOpen,
}: {
  unreadUpdate: boolean;
  pendingUpdate: PendingUpdate | null;
  onUpdate: () => void;
  onNavigate: (page: PageId) => void;
  onOpen: (place: Place) => void;
}) {
  const t = useMessages(messages);
  return (
    <>
      {pendingUpdate && (
        <UpdateHint
          update={pendingUpdate}
          onUpdate={onUpdate}
          onOpen={() => onOpen({ page: "settings", section: "general" })}
        />
      )}
      <div className="rail-foot">
        <button
          type="button"
          className="rail-settings"
          aria-label={unreadUpdate ? t.settingsWithUpdate : t.settings}
          title={unreadUpdate ? t.settingsWithUpdate : t.settings}
          onClick={() => onNavigate("settings")}
        >
          <Icon>
            <circle cx="12" cy="12" r="3" />
            <path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M5.6 18.4l2.1-2.1M16.3 7.7l2.1-2.1" />
          </Icon>
          {unreadUpdate && <span className="rail-update-dot" aria-hidden="true" />}
        </button>
        <AgentEntry onOpen={() => onOpen({ page: "settings", section: "sources" })} />
      </div>
    </>
  );
}

/** Ready updates act here; notes and failures keep their full explanation in General. */
function UpdateHint({
  update,
  onUpdate,
  onOpen,
}: {
  update: PendingUpdate;
  onUpdate: () => void;
  onOpen: () => void;
}) {
  const t = useMessages(messages);
  const ready = update.phase === "ready" || update.phase === "installing";
  const label = update.failed
    ? t.updateFailed(update.version)
    : {
        available: t.updateAvailable,
        downloading: t.updateDownloading,
        ready: t.updateReady,
        installing: t.updateReady,
      }[update.phase](update.version);
  return (
    <div className="rail-update-row">
      <Button
        variant="ghost"
        pending={update.phase === "installing"}
        icon={
          <Icon size={14} stroke={2}>
            <path d="M12 3v12M7 10l5 5 5-5M5 21h14" />
          </Icon>
        }
        onClick={ready && !update.failed ? onUpdate : onOpen}
      >
        <span className="rail-update-label">{label}</span>
      </Button>
      <Button variant="ghost" small aria-label={t.updateNotes} title={t.updateNotes} onClick={onOpen}>
        <Icon size={14}>
          <path d="M12 11v6M12 7h.01" />
          <circle cx="12" cy="12" r="9" />
        </Icon>
      </Button>
    </div>
  );
}

/** The rail while settings show: the way back, the title and the sections of settings. */
export function SettingsRail({
  section,
  unreadUpdate,
  onSelect,
  onBack,
}: {
  section: SettingsSection;
  unreadUpdate: boolean;
  onSelect: (section: SettingsSection) => void;
  onBack: () => void;
}) {
  const t = useMessages(messages);
  return (
    <div className="rail">
      <TitleBarSpace />
      <button type="button" className="rail-back" onClick={onBack}>
        <Icon size={14} stroke={1.8}>
          <path d="M15 6l-6 6 6 6" />
        </Icon>
        {t.back}
      </button>
      <p className="rail-title">{t.settings}</p>
      <nav className="rail-pages" aria-label={t.settingsSections}>
        <ul>
          <li>
            <RowButton current={section === "general"} onClick={() => onSelect("general")}>
              <span className="row-label">{t.general}</span>
              {unreadUpdate && (
                <>
                  <span className="rail-update-dot" aria-hidden="true" />
                  <span className="visually-hidden">{t.unreadUpdate}</span>
                </>
              )}
            </RowButton>
          </li>
          <li>
            <RowButton current={section === "sources"} onClick={() => onSelect("sources")}>
              <span className="row-label">{t.sourcesAndProjects}</span>
            </RowButton>
          </li>
          <li>
            <RowButton current={section === "commandLine"} onClick={() => onSelect("commandLine")}>
              <span className="row-label">{t.commandLine}</span>
            </RowButton>
          </li>
          <li>
            <RowButton current={section === "data"} onClick={() => onSelect("data")}>
              <span className="row-label">{t.data}</span>
            </RowButton>
          </li>
        </ul>
      </nav>
    </div>
  );
}

/** Until the projects are read, their rows hold their place; a failure is the page's to say. */
function ProjectRowsReading({ label }: { label: string }) {
  return [0, 1, 2].map((index) => (
    <li key={index} className="rail-skeleton">
      <SkeletonBlock shape="line" className="rail-skeleton-line" label={index === 0 ? label : undefined} />
    </li>
  ));
}
