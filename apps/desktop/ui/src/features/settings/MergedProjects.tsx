import { useMutation, useQueryClient } from "@tanstack/react-query";

import { useApi } from "../../api";
import type { MergedProject as Merged, Project } from "../../api";
import { useMessages } from "../../lib/i18n";
import { writeAndWaitForReads } from "../../queries/changes";
import { Button } from "../../shared/Button";
import { useShortPath } from "../../widgets/paths";
import { projectMessages as messages } from "./projectMessages";
import { SettingsProblem } from "./SettingsProblem";

/** The projects merged into `project`, where each merge can be undone. */
export function MergedProjects({ project, merged }: { project: Project; merged: Merged[] }) {
  const t = useMessages(messages);
  return (
    <>
      <p className="settings-panel-title">{t.mergedHeading(project.name)}</p>
      <ul className="settings-sublist" aria-label={t.mergedHeading(project.name)}>
        {merged.map((each) => (
          <MergedProject key={each.id} project={each} />
        ))}
      </ul>
    </>
  );
}

/**
 * Named as the user knows it, with its path: two directories can share a name, and the undo must
 * say which one it lists again, to the eye and to a screen reader alike.
 */
function MergedProject({ project }: { project: Merged }) {
  const api = useApi();
  const client = useQueryClient();
  const t = useMessages(messages);
  const shortPath = useShortPath();
  const unmerge = useMutation({
    mutationFn: () => writeAndWaitForReads(client, (receipt) => api.unmergeProject(project.id, receipt)),
  });
  const busy = unmerge.isPending;
  return (
    <li className="settings-subrow">
      <span className="settings-subrow-name">{t.projectChoice(project.name, shortPath(project.id))}</span>
      <Button
        small
        onClick={() => unmerge.mutate()}
        pending={busy}
        aria-label={t.unmergeProject(project.name, project.id)}
      >
        {t.unmerge}
      </Button>
      {unmerge.isError && <SettingsProblem failed={t.cannotUnmerge} error={unmerge.error} />}
    </li>
  );
}
