import { Activity, type ComponentType, type ReactNode } from "react";

import { ArtifactsPage } from "../features/artifacts/ArtifactsPage";
import { HomePage } from "../features/home/HomePage";
import { ProjectsPage } from "../features/projects/ProjectsPage";
import { PromptsPage } from "../features/prompts/PromptsPage";
import { SearchPage } from "../features/search/SearchPage";
import { SettingsPage } from "../features/settings/SettingsPage";
import { useMessages } from "../lib/i18n";
import { Button } from "../shared/Button";
import { Icon } from "../shared/Icon";
import type { Place } from "../shared/places";
import type { SyncFailureInfo } from "../widgets/SyncFailure";
import { messages } from "./messages";

/** What the frame gives every page. */
export interface PageProps {
  /** Distinguishes a read blocked by sync from a separate page error. */
  syncFailure: SyncFailureInfo | null;
  /** Where another page sent the user on this one, if it did. */
  place: Place | null;
  /** Shows `place` on its page. */
  open: (place: Place) => void;
}

/**
 * Every page of the main window; the home page opens at start. The rail decides how each is
 * reached (Rail.tsx): home, projects, artifacts and prompts are rows in it, search is its search
 * box and settings is the gear at its foot. A conversation opens beside the projects page's list.
 */
export const pages = {
  home: HomePage,
  projects: ProjectsPage,
  artifacts: ArtifactsPage,
  prompts: PromptsPage,
  search: SearchPage,
  settings: SettingsPage,
} satisfies Record<string, ComponentType<PageProps>>;

export type PageId = keyof typeof pages;

export const firstPage: PageId = "home";

export function PageContent({
  current,
  returnPage,
  backToSource,
  settingsReturnPage,
  children,
  ...props
}: PageProps & {
  current: PageId;
  returnPage: "prompts" | "artifacts" | "search" | null;
  backToSource: () => void;
  settingsReturnPage: PageId | null;
  children?: ReactNode;
}) {
  const { open } = props;
  const t = useMessages(messages);
  const keepPrompts = current === "prompts" || returnPage === "prompts" || settingsReturnPage === "prompts";
  const keepArtifacts =
    current === "artifacts" || returnPage === "artifacts" || settingsReturnPage === "artifacts";
  const keepSearch = current === "search" || returnPage === "search" || settingsReturnPage === "search";
  const Page = pages[current];
  return (
    <>
      {keepSearch && (
        <Activity mode={current === "search" ? "visible" : "hidden"}>
          <SearchPage syncFailure={props.syncFailure} open={open} />
        </Activity>
      )}
      {keepPrompts && (
        // Hiding the list preserves its filters, expanded prompts and the loaded portion of the list.
        <Activity mode={current === "prompts" ? "visible" : "hidden"}>
          <PromptsPage syncFailure={props.syncFailure} open={open} />
        </Activity>
      )}
      {keepArtifacts && (
        // Keep the selected preview and filters alive until the user returns from its conversation.
        <Activity mode={current === "artifacts" ? "visible" : "hidden"}>
          <ArtifactsPage syncFailure={props.syncFailure} open={open} />
        </Activity>
      )}
      {current === "projects" && returnPage !== null && (
        <div className="app-source-back">
          <Button small variant="ghost" tabIndex={0} autoFocus onClick={backToSource}>
            <Icon>
              <path d="m14 6-6 6 6 6" />
            </Icon>
            {returnPage === "search"
              ? t.backToSearch
              : returnPage === "prompts"
                ? t.backToPrompts
                : t.backToArtifacts}
          </Button>
        </div>
      )}
      {current !== "prompts" &&
        current !== "artifacts" &&
        current !== "search" &&
        (children ?? <Page {...props} />)}
    </>
  );
}
