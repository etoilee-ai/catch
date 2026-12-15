import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { pendingProjectId, useApi, errorDetail, failureSentence } from "../../api";
import type { Project, Session } from "../../api";
import { useLocale, useMessages } from "../../lib/i18n";
import { writeAndWaitForReads } from "../../queries/changes";
import { useAgentName } from "../../widgets/agents";
import { Button } from "../../shared/Button";
import { Icon } from "../../shared/Icon";
import { ConversationList } from "../../widgets/ConversationList";
import { FilterMenu } from "../../shared/FilterMenu";
import { useConversationTitle } from "../../shared/firstSentence";
import { ProjectSquare } from "../../shared/marks";
import { useShortPath } from "../../widgets/paths";
import { useProjectLabel } from "../../shared/projectLabels";
import { projectMessages as messages } from "./projectMessages";
import { ProblemText } from "../../widgets/ProblemText";
import { SettingsProblem } from "./SettingsProblem";

/**
 * 未归类 · 默认分组, the card's last row (PRD FR-20): conversations without a project directory
 * wait here, and 归到项目 lists them, each with the project it can be put into. `count` is how many
 * there are; `projects` are the projects they can go to.
 */
export function UnclassifiedRow({
  count,
  projects,
  pending = false,
}: {
  count: number;
  projects: Project[];
  pending?: boolean;
}) {
  const label = useProjectLabel([]);
  const t = useMessages(messages);
  const [open, setOpen] = useState(false);
  // Placing the last one closes the list; a conversation moved back later does not reopen it.
  if (open && count === 0) setOpen(false);
  return (
    <li>
      <div className="settings-row" data-quiet>
        <ProjectSquare color={null} />
        <span className="settings-row-main">
          <span className="settings-row-name">
            {pending ? label({ id: pendingProjectId, name: "" }) : t.unclassified}
          </span>
          <span className="settings-row-hint">
            {pending ? t.pendingHint(count) : count > 0 ? t.unclassifiedHint(count) : t.noUnclassified}
          </span>
        </span>
        {count > 0 && projects.length > 0 && (
          <Button small variant="ghost" aria-expanded={open} onClick={() => setOpen(!open)}>
            {t.placeInProject}
            <Icon size={12}>
              <path d={open ? "m6 15 6-6 6 6" : "m6 9 6 6 6-6"} />
            </Icon>
          </Button>
        )}
      </div>
      {open && (
        <div className="settings-panel">
          <p className="settings-panel-title">{t.placeHint}</p>
          <ConversationList
            projectId={pending ? pendingProjectId : ""}
            agent={null}
            archived={false}
            cannotRead={t.cannotReadUnclassified}
            renderActions={(session) => <PlaceInProject session={session} projects={projects} />}
          />
        </div>
      )}
    </li>
  );
}

function PlaceInProject({ session, projects }: { session: Session; projects: Project[] }) {
  const api = useApi();
  const client = useQueryClient();
  const t = useMessages(messages);
  const locale = useLocale();
  const shortPath = useShortPath();
  const place = useMutation({
    mutationFn: (projectId: string) =>
      writeAndWaitForReads(client, (receipt) =>
        api.placeSession(session.agent, session.session_id, projectId, receipt),
      ),
  });
  const busy = place.isPending;
  return (
    <>
      {place.isError && (
        <ProblemText
          as="span"
          className="settings-problem"
          role="alert"
          detail={errorDetail(place.error)}
          action={
            <>
              {" "}
              <Button small onClick={() => place.variables !== undefined && place.mutate(place.variables)}>
                {t.retry}
              </Button>
            </>
          }
        >
          {failureSentence(t.cannotPlace, place.error, locale)}
        </ProblemText>
      )}
      <FilterMenu
        value=""
        pending={busy}
        disabled={projects.length === 0}
        searchLabel={t.placeSearch}
        onChange={(projectId) => {
          if (projectId !== "" && !busy) place.mutate(projectId);
        }}
        options={[
          { value: "", label: t.placeIn },
          // Two projects can share a name; the path says which one.
          ...projects.map((project) => ({
            value: project.id,
            label: t.projectChoice(project.name, shortPath(project.id)),
            mark: <ProjectSquare color={project.color} />,
          })),
        ]}
      />
    </>
  );
}

/** The conversations the user put into `project` by hand, each of which can go back. */
export function PlacedByHand({ project, sessions }: { project: Project; sessions: Session[] }) {
  const t = useMessages(messages);
  return (
    <>
      <p className="settings-panel-title">{t.placedHeading(project.name)}</p>
      <ul className="settings-sublist" aria-label={t.placedHeading(project.name)}>
        {sessions.map((session) => (
          <PlacedSession key={`${session.agent}/${session.session_id}`} session={session} />
        ))}
      </ul>
    </>
  );
}

function PlacedSession({ session }: { session: Session }) {
  const api = useApi();
  const client = useQueryClient();
  const t = useMessages(messages);
  const agentName = useAgentName();
  const titleOf = useConversationTitle();
  const unplace = useMutation({
    mutationFn: () =>
      writeAndWaitForReads(client, (receipt) =>
        api.placeSession(session.agent, session.session_id, null, receipt),
      ),
  });
  const busy = unplace.isPending;
  return (
    <li className="settings-subrow">
      <span className="settings-subrow-name">{titleOf(session) ?? t.noTextInput}</span>
      <span className="settings-meta">{agentName(session.agent)}</span>
      <Button small onClick={() => unplace.mutate()} pending={busy}>
        {t.unplace}
      </Button>
      {unplace.isError && <SettingsProblem failed={t.cannotUnplace} error={unplace.error} />}
    </li>
  );
}
