import { pendingProjectId } from "../../api";
import type { ReactNode } from "react";

import { FolderHint, useFolderAccess } from "../../widgets/FolderAccess";

/**
 * A project's row in the home table. A project in a folder macOS protects that Catch does not read
 * yet (ADR-0011) says so under its row, with the step that changes it; the step is a button of its
 * own, so it sits beside the row's button rather than in it.
 */
export function FolderItem({ projectId, children }: { projectId: string; children: ReactNode }) {
  const folders = useFolderAccess();
  const access = projectId === pendingProjectId ? undefined : folders.unread(projectId);
  return (
    <li className={access === undefined ? undefined : "home-folder-row"}>
      {children}
      {access !== undefined && (
        // A div: a failed step's 「详情」 opens a block below its sentence.
        <div className="home-folder-line">
          <FolderHint access={access} />
        </div>
      )}
    </li>
  );
}
