import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";

import { useApi } from "../../api";
import { pendingProjectId } from "../../api";
import type { Project } from "../../api";
import { useMessages } from "../../lib/i18n";
import { writeAndWaitForReads } from "../../queries/changes";
import { projectChangesQuery } from "../../queries/projects";
import { Button } from "../../shared/Button";
import { FilterMenu } from "../../shared/FilterMenu";
import { ProjectSquare } from "../../shared/marks";
import { useShortPath } from "../../widgets/paths";
import { projectMessages as messages } from "./projectMessages";
import { SettingsProblem } from "./SettingsProblem";
import { isWaiting, useReadState } from "../../widgets/readState";
import { AfterSync } from "../../widgets/SyncFailure";

/**
 * Picks another project to show as part of `project` (PRD FR-20), after saying what follows and
 * that it can be undone. `projects` are the other projects that can be merged in.
 */
export function MergeProject({
  project,
  projects,
  onDone,
}: {
  project: Project;
  projects: Project[];
  onDone: () => void;
}) {
  const api = useApi();
  const client = useQueryClient();
  const t = useMessages(messages);
  const shortPath = useShortPath();
  const ids = useId();
  const [chosen, setChosen] = useState<string | null>(null);
  const merge = useMutation({
    mutationFn: (other: string) =>
      writeAndWaitForReads(client, (receipt) => api.mergeProject(other, project.id, receipt)),
    onSuccess: onDone,
  });
  // Projects already merged into the chosen one move along with it, and unmerging it later leaves
  // them where they went; the confirmation names them, so it waits until they are read.
  const changes = useQuery(projectChangesQuery(api));
  const choices = projects.filter((other) => other.id !== project.id && other.id !== pendingProjectId);
  const other = choices.find((each) => each.id === chosen);
  const carriedNames = changes.data
    ?.find((each) => each.project_id === chosen)
    ?.merged.map((merged) => merged.name);
  const changesRead = useReadState(changes);
  const carriedRead = changesRead.kind === "ready";
  return (
    <>
      <p className="settings-panel-title">{t.mergeHint(project.name)}</p>
      <div>
        <FilterMenu
          value={chosen ?? ""}
          disabled={merge.isPending || choices.length === 0}
          searchLabel={t.mergeSearch}
          onChange={(value) => {
            // A merge on its way stays the one confirmed; another pick would let a second one start.
            if (merge.isPending) return;
            merge.reset();
            setChosen(value === "" ? null : value);
          }}
          options={[
            { value: "", label: t.mergeChoose },
            // Names default to the directory's, so two projects can share one; the path tells them apart.
            ...choices.map((each) => ({
              value: each.id,
              label: t.projectChoice(each.name, shortPath(each.id)),
              mark: <ProjectSquare color={each.color} />,
            })),
          ]}
        />
      </div>
      {other !== undefined && (
        <div
          className="confirm"
          role="alertdialog"
          aria-labelledby={`${ids}-merge-title`}
          aria-describedby={`${ids}-merge-paths ${ids}-merge-body ${ids}-merge-carried`}
        >
          <p id={`${ids}-merge-title`} className="confirm-title">
            {t.mergeTitle(other.name, project.name)}
          </p>
          <p id={`${ids}-merge-paths`} className="confirm-body">
            {t.mergePaths(shortPath(other.id), shortPath(project.id))}
          </p>
          <p id={`${ids}-merge-body`} className="confirm-body">
            {t.mergeBody(other.name, project.name, other.session_count)}
          </p>
          <p id={`${ids}-merge-carried`} className="confirm-body">
            {carriedRead
              ? carriedNames !== undefined && t.mergeCarries(other.name, project.name, carriedNames)
              : isWaiting(changesRead) && t.readingMerged}
          </p>
          {/* The merge waits for what it carries; the page's sync recovery says why it cannot be read. */}
          {changesRead.kind === "after-sync" && <AfterSync />}
          {changesRead.kind === "failed" && (
            <SettingsProblem read failed={t.cannotReadMerged} error={changesRead.error}>
              <Button onClick={() => changes.refetch()}>{t.retry}</Button>
            </SettingsProblem>
          )}
          {merge.isError && <SettingsProblem failed={t.cannotMerge} error={merge.error} />}
          <div className="settings-actions">
            <Button variant="ghost" onClick={() => setChosen(null)} disabled={merge.isPending}>
              {t.cancel}
            </Button>
            <Button
              variant="tonal"
              onClick={() => merge.mutate(other.id)}
              pending={merge.isPending}
              disabled={!carriedRead}
            >
              {t.confirmMerge}
            </Button>
          </div>
        </div>
      )}
    </>
  );
}
