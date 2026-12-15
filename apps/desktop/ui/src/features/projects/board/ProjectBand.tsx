import { useLibraryEntry } from "../../../widgets/LibraryEntry";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLayoutEffect, useRef, useState } from "react";

import { useApi, type Project, errorDetail, failureSentence } from "../../../api";
import { formatDay } from "../../../lib/format";
import { useLocale, useMessages } from "../../../lib/i18n";
import { isMac } from "../../../lib/platform";
import type { Opened } from "../../../shared/places";
import { writeAndWaitForReads } from "../../../queries/changes";
import { projectOverviewQuery } from "../../../queries/projects";
import { useAgentName } from "../../../widgets/agents";
import { Button } from "../../../shared/Button";
import { CopyContext } from "../../../widgets/CopyContext";
import { FolderNotice, useFolderAccess } from "../../../widgets/FolderAccess";
import { useFirstSentence } from "../../../shared/firstSentence";
import { Icon } from "../../../shared/Icon";
import { SkeletonBlock } from "../../../shared/states";
import { projectColor } from "../../../shared/projectColors";
import { messages } from "../messages";
import "./ProjectBand.css";
import { ProblemText } from "../../../widgets/ProblemText";
import { isWaiting, useReadState } from "../../../widgets/readState";

/**
 * The top of one project's page (the design's colour band, PRD FR-14): its name, what it is for in
 * the words of whoever said it, when it started, which agents worked in it and what it holds. The
 * purpose can be put in the user's own words; the rest of a project is edited in settings.
 */
export function ProjectBand({
  project,
  label,
  opened,
}: {
  project: Project;
  label: string;
  opened: Opened | undefined;
}) {
  const api = useApi();
  const t = useMessages(messages);
  const locale = useLocale();
  const library = useLibraryEntry(
    { kind: "project", project: project.id, label },
    opened?.kind === "conversation" ? opened : undefined,
  );
  const agentName = useAgentName();
  const sentenceOf = useFirstSentence();
  const overview = useQuery(projectOverviewQuery(api, project.id));
  const access = useFolderAccess().unread(project.id);
  const read = overview.data;
  const overviewRead = useReadState(overview);
  const unclassified = project.id === "";
  const purpose = unclassified
    ? { text: t.unclassifiedPurpose, hint: undefined }
    : read?.purpose == null
      ? null
      : read.purpose.source === "edited"
        ? { text: read.purpose.text, hint: t.purposeEdited }
        : read.purpose.source === "readme"
          ? { text: read.purpose.text, hint: t.purposeFromReadme }
          : { text: sentenceOf(read.purpose.text), hint: t.purposeFromFirstPrompt };
  const facts = [
    ...(read?.started_at == null ? [] : [t.started(formatDay(read.started_at, locale))]),
    t.agents(project.agents.map(agentName)),
    t.conversationCount(project.session_count),
    ...(read === undefined ? [] : [t.artifactCount(read.artifact_count)]),
  ];
  return (
    <header className="project-band" data-project-color={projectColor(project.color) ?? "none"}>
      <div className="project-band-title" data-tauri-drag-region={isMac || undefined}>
        <span
          className="project-band-square"
          aria-hidden="true"
          data-tauri-drag-region={isMac || undefined}
        />
        {/* Names default to the directory's, so the path says which project this is. */}
        <h1 id="project-title" title={project.id || undefined} data-tauri-drag-region={isMac || undefined}>
          {label}
        </h1>
        {/* Keyed by project, so what a copy said stays with the project it was copied from. */}
        {library.entry ?? (
          <CopyContext
            what="project"
            key={project.id}
            compact
            label={t.copyProjectContext}
            icon={
              <Icon size={14}>
                <rect x="8" y="8" width="12" height="12" rx="2" />
                <path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" />
              </Icon>
            }
            read={() => api.projectContext(project.id, locale)}
            shortcut={opened?.kind !== "conversation"}
          />
        )}
      </div>
      {library.feedback}
      {/* Unclassified conversations are not a project, so there is nothing to edit. */}
      {unclassified ? (
        <p className="project-band-purpose">{purpose?.text}</p>
      ) : (
        <ProjectPurpose
          project={project}
          shown={purpose?.text ?? ""}
          hint={purpose?.hint}
          written={read?.purpose?.source === "edited" ? read.purpose.text : ""}
          ready={overviewRead.kind === "ready"}
          reading={isWaiting(overviewRead)}
        />
      )}
      <p className="project-band-facts">{facts.join(" · ")}</p>
      {access !== undefined && (
        <div className="project-band-folder">
          <FolderNotice access={access} />
        </div>
      )}
      {overviewRead.kind === "failed" && (
        <ProblemText
          className="project-band-problem"
          role="alert"
          detail={errorDetail(overviewRead.error)}
          action={
            <>
              {" "}
              <Button onClick={() => overview.refetch()}>{t.retry}</Button>
            </>
          }
        >
          {failureSentence(t.cannotReadOverview, overviewRead.error, locale)}
        </ProblemText>
      )}
    </header>
  );
}

function ProjectPurpose({
  project,
  shown,
  hint,
  written,
  ready,
  reading,
}: {
  project: Project;
  shown: string;
  hint: string | undefined;
  written: string;
  /** Whether the purpose was read: before that, inviting the user to write one could be wrong. */
  ready: boolean;
  reading: boolean;
}) {
  const t = useMessages(messages);
  const [panel, setPanel] = useState<"read" | "edit" | null>(null);
  const [truncated, setTruncated] = useState(false);
  const preview = useRef<HTMLParagraphElement>(null);
  const edit = useRef<HTMLButtonElement>(null);
  const read = useRef<HTMLButtonElement>(null);
  const text = shown || (ready ? t.writePurpose : "");

  useLayoutEffect(() => {
    const element = preview.current;
    if (!element) return;
    const measure = () => setTruncated(shown !== "" && element.scrollHeight > element.clientHeight);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [shown]);

  const close = () => {
    (panel === "read" && truncated ? read : edit).current?.focus();
    setPanel(null);
  };

  return (
    <div className="project-band-purpose-row">
      {reading && !ready ? (
        <SkeletonBlock shape="line" label={t.readingPurpose} className="project-band-purpose-skeleton" />
      ) : (
        <p className="project-band-purpose" ref={preview} title={hint}>
          {text}
        </p>
      )}
      <div className="project-band-purpose-actions">
        <button
          ref={edit}
          type="button"
          className="project-band-purpose-icon"
          title={t.editPurpose}
          aria-label={t.editPurpose}
          aria-haspopup="dialog"
          aria-expanded={panel === "edit"}
          disabled={!ready}
          onClick={() => setPanel("edit")}
        >
          <Icon size={12} stroke={1.8}>
            <path d="M4 20h4L19 9l-4-4L4 16z" />
          </Icon>
        </button>
        <button
          ref={read}
          type="button"
          className="project-band-purpose-more"
          aria-haspopup="dialog"
          aria-expanded={panel === "read"}
          data-visible={truncated || panel === "read"}
          disabled={panel === "edit"}
          onClick={() => setPanel("read")}
        >
          {t.viewPurpose}
        </button>
      </div>
      {panel === "edit" && (
        <PurposeEditor project={project} shown={shown} written={written} onClose={close} />
      )}
      {panel === "read" && (
        <div
          className="project-band-purpose-panel"
          role="dialog"
          aria-label={t.fullPurpose}
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            event.stopPropagation();
            close();
          }}
        >
          <div className="project-band-purpose-heading">
            <h2>{t.fullPurpose}</h2>
            <button
              type="button"
              className="project-band-purpose-icon"
              aria-label={t.closePurpose}
              title={t.closePurpose}
              autoFocus
              onClick={close}
            >
              <Icon size={14}>
                <path d="m6 6 12 12M18 6 6 18" />
              </Icon>
            </button>
          </div>
          <p className="project-band-purpose-full" title={hint} tabIndex={0}>
            {text}
          </p>
        </div>
      )}
    </div>
  );
}

/**
 * Saving it empty puts back what Catch finds by itself; unchanged, nothing is written.
 */
function PurposeEditor({
  project,
  shown,
  written,
  onClose,
}: {
  project: Project;
  /** The purpose as the band shows it. */
  shown: string;
  /** What the user wrote before, empty when they did not. */
  written: string;
  onClose: () => void;
}) {
  const api = useApi();
  const client = useQueryClient();
  const t = useMessages(messages);
  const locale = useLocale();
  // `null` until the user types: the words shown follow the purpose as it is read, and saving them
  // untouched writes nothing, even when they arrived after the input opened.
  const [text, setText] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: (value: string | null) =>
      writeAndWaitForReads(client, (receipt) =>
        api.changeProject(project.id, [{ kind: "purpose", value }], receipt),
      ),
    onSuccess: onClose,
  });
  return (
    <div
      className="project-band-purpose-panel"
      role="dialog"
      aria-label={t.editPurpose}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
        event.stopPropagation();
        if (!save.isPending) onClose();
      }}
    >
      <h2>{t.editPurpose}</h2>
      <form
        className="project-band-purpose-editor"
        aria-label={t.editPurpose}
        onSubmit={(event) => {
          event.preventDefault();
          if (save.isPending) return;
          const value = text?.trim() ?? null;
          if (value === null || value === (written || shown) || (value === "" && written === "")) onClose();
          else save.mutate(value || null);
        }}
      >
        <textarea
          aria-label={t.purpose}
          value={text ?? (written || shown)}
          placeholder={t.purposeHint}
          rows={4}
          autoFocus
          readOnly={save.isPending}
          onChange={(event) => setText(event.target.value)}
        />
        {save.isError && (
          <ProblemText className="project-band-problem" role="alert" detail={errorDetail(save.error)}>
            {failureSentence(t.cannotSave, save.error, locale)}
          </ProblemText>
        )}
        <div className="project-band-purpose-footer">
          <Button variant="ghost" onClick={onClose} disabled={save.isPending}>
            {t.cancel}
          </Button>
          <Button type="submit" variant="tonal" pending={save.isPending}>
            {t.save}
          </Button>
        </div>
      </form>
    </div>
  );
}
