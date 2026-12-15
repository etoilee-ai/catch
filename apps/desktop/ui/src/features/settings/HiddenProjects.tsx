import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { useApi, errorDetail, failureSentence } from "../../api";
import type { Project } from "../../api";
import { useLocale, useMessages } from "../../lib/i18n";
import { writeAndWaitForReads } from "../../queries/changes";
import { Button } from "../../shared/Button";
import { ProjectSquare } from "../../shared/marks";
import { useShortPath } from "../../widgets/paths";
import { projectMessages as messages } from "./projectMessages";
import { hiddenProjectsQuery } from "../../queries/projects";
import { SettingsProblem } from "./SettingsProblem";
import { ProblemText } from "../../widgets/ProblemText";
import { useReadState } from "../../widgets/readState";

/**
 * The projects the user stopped showing, under the project card, so each can be shown again.
 * Nothing shows while there are none.
 */
export function HiddenProjects() {
  const api = useApi();
  const t = useMessages(messages);
  const hidden = useQuery(hiddenProjectsQuery(api));
  const [open, setOpen] = useState(false);
  const read = useReadState(hidden);
  if (read.kind === "failed") {
    return (
      <SettingsProblem read failed={t.cannotReadHidden} error={read.error}>
        <Button onClick={() => hidden.refetch()}>{t.retry}</Button>
      </SettingsProblem>
    );
  }
  const projects = hidden.data ?? [];
  if (projects.length === 0) return null;
  return (
    <>
      <div className="settings-actions">
        <button type="button" className="settings-link" aria-expanded={open} onClick={() => setOpen(!open)}>
          {t.hiddenProjects(projects.length)}
        </button>
      </div>
      {open && (
        <ul className="settings-card hidden-list" aria-label={t.hiddenProjects(projects.length)}>
          {projects.map((project) => (
            <HiddenProject key={project.id} project={project} />
          ))}
        </ul>
      )}
    </>
  );
}

function HiddenProject({ project }: { project: Project }) {
  const api = useApi();
  const client = useQueryClient();
  const t = useMessages(messages);
  const locale = useLocale();
  const shortPath = useShortPath();
  const unhide = useMutation({
    mutationFn: () =>
      writeAndWaitForReads(client, (receipt) =>
        api.changeProject(project.id, [{ kind: "hidden", value: false }], receipt),
      ),
  });
  const busy = unhide.isPending;
  // Two directories can share a name, so each row and its button say which path they show again.
  return (
    <li>
      <div className="settings-row">
        <ProjectSquare color={project.color} />
        <span className="settings-row-main">
          <span className="settings-row-name">{project.name}</span>
          <code className="settings-path">{shortPath(project.id)}</code>
        </span>
        <Button
          small
          onClick={() => unhide.mutate()}
          pending={busy}
          aria-label={t.unhideProject(project.name, project.id)}
        >
          {t.unhide}
        </Button>
      </div>
      {unhide.isError && (
        <div className="settings-panel">
          <ProblemText className="settings-problem" role="alert" detail={errorDetail(unhide.error)}>
            {failureSentence(t.cannotUnhide, unhide.error, locale)}
          </ProblemText>
        </div>
      )}
    </li>
  );
}
