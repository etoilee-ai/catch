import { WindowDragRegion } from "../../shared/WindowDragRegion";
import { useMessages } from "../../lib/i18n";
import type { Place } from "../../shared/places";
import { SyncFailure, SyncFailureContext, type SyncFailureInfo } from "../../widgets/SyncFailure";
import { ExcludedDirs } from "./ExcludedDirs";
import { messages } from "./messages";
import { ProjectsCard } from "./ProjectsCard";
import { ProtectedFolders } from "./ProtectedFolders";
import { SourceList } from "./SourceList";
import "./SettingsPage.css";

/**
 * 设置 · 来源与项目 (PRD 7.1): what Catch reads and from where, how it groups conversations
 * into projects, and which directories it leaves alone.
 */
export function SettingsPage({
  syncFailure,
  place,
}: {
  syncFailure: SyncFailureInfo | null;
  place: Place | null;
}) {
  const t = useMessages(messages);
  const openAgent = place?.page === "settings" ? place.unreadableAgent : undefined;
  return (
    <div className="settings-page">
      <WindowDragRegion />
      <section className="settings-content" aria-labelledby="sources-title">
        <h1 id="sources-title" className="settings-title">
          {t.sourcesAndProjects}
        </h1>
        <p className="settings-intro">{t.readOnlyPromise}</p>
        <SyncFailure failure={syncFailure} layout="inline" />
        {/* The sync failure above says why the sections cannot read; they do not say it again. */}
        <SyncFailureContext.Provider value={syncFailure}>
          {/* Keyed so a notice naming another agent opens its card even if this page stays mounted. */}
          <SourceList key={openAgent} openAgent={openAgent} />
          <ProjectsCard />
          <ProtectedFolders />
          <h2 className="settings-heading settings-subtitle">{t.excludedDirs}</h2>
          <ExcludedDirs />
        </SyncFailureContext.Provider>
      </section>
    </div>
  );
}
