import { useQuery } from "@tanstack/react-query";
import { useId } from "react";

import { useApi } from "../../api";
import { useMessages } from "../../lib/i18n";
import { projectsQuery } from "../../queries/projects";
import { FolderStep, useFolderAccess, useFolderName } from "../../widgets/FolderAccess";
import { useProjectLabel } from "../../shared/projectLabels";
import { isMac } from "../../lib/platform";
import { Button } from "../../shared/Button";
import { useExplainedBySync } from "../../widgets/SyncFailure";
import { messages } from "./messages";
import { SettingsProblem } from "./SettingsProblem";

/**
 * The folders macOS protects that hold projects, each with what macOS answered (ADR-0011). Access
 * is given per folder, so the step is here once per folder rather than on every project in it. A
 * folder only an agent working elsewhere wrote to is listed too: this is where it can be let in.
 * Nothing shows on Windows or while no project or written file is in such a folder.
 */
export function ProtectedFolders() {
  const api = useApi();
  const t = useMessages(messages);
  const folderName = useFolderName();
  const id = useId();
  const { all, failure, retrying, retry } = useFolderAccess();
  const projects = useQuery(projectsQuery(api));
  const label = useProjectLabel(projects.data ?? []);
  // Only macOS protects folders; a sync failure that explains the read already says why.
  const explained = useExplainedBySync(failure);
  if (failure !== null && isMac && !explained) {
    return (
      <section aria-labelledby={id}>
        <div className="settings-heading">
          <h2 id={id} className="settings-subtitle">
            {t.protectedFolders}
          </h2>
        </div>
        <SettingsProblem read failed={t.cannotReadProtectedFolders} error={failure}>
          <Button pending={retrying} onClick={() => void retry()}>
            {t.retry}
          </Button>
        </SettingsProblem>
      </section>
    );
  }
  if (all.length === 0) return null;
  const name = (projectId: string) =>
    label(projects.data?.find((project) => project.id === projectId) ?? { id: projectId, name: projectId });
  return (
    <section aria-labelledby={id}>
      <div className="settings-heading">
        <h2 id={id} className="settings-subtitle">
          {t.protectedFolders}
        </h2>
        <span className="settings-heading-note">{t.protectedFoldersHint}</span>
      </div>
      <ul className="settings-card" aria-labelledby={id}>
        {all.map((access) => (
          <li key={access.folder}>
            <div className="settings-row">
              <span className="settings-row-main">
                <span className="settings-row-name">{folderName(access.folder)}</span>
                <span className="settings-row-hint">
                  {access.project_ids.length > 0
                    ? access.project_ids.map(name).join(t.listSeparator)
                    : t.writtenFilesOnly}
                </span>
              </span>
              <span className="settings-folder-state" data-state={access.state}>
                {t.folderState(access.state)}
              </span>
              {access.state !== "allowed" && <FolderStep access={access} />}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
