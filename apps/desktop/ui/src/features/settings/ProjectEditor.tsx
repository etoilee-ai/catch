import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";

import { useApi, errorDetail, failureSentence } from "../../api";
import type { Project, ProjectChange } from "../../api";
import { useLocale, useMessages } from "../../lib/i18n";
import { writeAndWaitForReads } from "../../queries/changes";
import { projectOverviewQuery } from "../../queries/projects";
import { Button } from "../../shared/Button";
import { Spinner } from "../../shared/Spinner";
import { SkeletonBlock } from "../../shared/states";
import { PROJECT_COLORS, projectColor } from "../../shared/projectColors";
// The swatches take their colours from the shared project colour marks.
import "../../shared/marks.css";
import "./ProjectEditor.css";
import { projectMessages as messages } from "./projectMessages";
import { ProblemText } from "../../widgets/ProblemText";

/** The directory's own name, which a project's name falls back to. */
function directoryName(projectId: string): string {
  return (
    projectId
      .split(/[/\\]/u)
      .filter((part) => part !== "")
      .at(-1) ?? projectId
  );
}

/** Untouched fields follow refreshed data; a draft keeps the value the user actually edited. */
function useDraft<T>(current: T) {
  const [draft, setDraft] = useState<{ original: T; value: T } | null>(null);
  return {
    value: draft === null ? current : draft.value,
    original: draft === null ? current : draft.original,
    update: (value: T) =>
      setDraft((before) => ({ original: before === null ? current : before.original, value })),
  };
}

/**
 * What the user can change about a project (PRD FR-20): its name, its color and what it is for.
 * Only what the user changed is written; the rest stays as it was.
 */
export function ProjectEditor({ project, onClose }: { project: Project; onClose: () => void }) {
  const api = useApi();
  const client = useQueryClient();
  const t = useMessages(messages);
  const locale = useLocale();
  const ids = useId();
  const overview = useQuery(projectOverviewQuery(api, project.id));
  // Only what the user wrote is theirs to edit; a README or their first words are shown as the hint.
  const written = overview.data?.purpose?.source === "edited" ? overview.data.purpose.text : "";
  const name = useDraft(project.name);
  const color = useDraft(projectColor(project.color));
  const purpose = useDraft(written);
  // Typing before the purpose is read would replace words the user has not seen.
  const purposeReady = overview.data !== undefined;
  const save = useMutation({
    mutationFn: (changes: ProjectChange[]) =>
      writeAndWaitForReads(client, (receipt) => api.changeProject(project.id, changes, receipt)),
    onSuccess: onClose,
  });
  const busy = save.isPending;
  const directory = directoryName(project.id);

  const changes = (): ProjectChange[] => [
    ...(name.value.trim() === name.original
      ? []
      : [{ kind: "name" as const, value: name.value.trim() || null }]),
    ...(color.value === color.original ? [] : [{ kind: "color" as const, value: color.value }]),
    ...(!purposeReady || purpose.value.trim() === purpose.original
      ? []
      : [{ kind: "purpose" as const, value: purpose.value.trim() || null }]),
  ];

  return (
    <form
      className="project-editor"
      aria-label={t.editProject}
      onSubmit={(event) => {
        event.preventDefault();
        if (busy) return;
        const pending = changes();
        if (pending.length === 0) onClose();
        else save.mutate(pending);
      }}
    >
      <div className="editor-field">
        <label className="editor-label" htmlFor={`${ids}-name-input`}>
          {t.name}
        </label>
        <input
          id={`${ids}-name-input`}
          className="editor-input"
          value={name.value}
          disabled={busy}
          placeholder={directory}
          aria-describedby={`${ids}-name`}
          onChange={(event) => name.update(event.target.value)}
        />
        <span id={`${ids}-name`} className="editor-hint">
          {t.nameHint(directory)}
        </span>
      </div>
      <fieldset className="editor-field">
        <legend className="editor-label">{t.color}</legend>
        <div className="color-choices">
          {[null, ...PROJECT_COLORS].map((choice) => (
            <label key={choice ?? "none"} className="color-choice">
              <input
                type="radio"
                name={`${ids}-color`}
                checked={color.value === choice}
                disabled={busy}
                onChange={() => color.update(choice)}
              />
              <span className="project-color" data-project-color={choice ?? "none"} aria-hidden="true" />
              {choice === null ? t.noColor : t.colorName(choice)}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="editor-field">
        <label className="editor-label" htmlFor={overview.isPending ? undefined : `${ids}-purpose-input`}>
          {t.purpose}
        </label>
        {overview.isPending ? (
          <div className="editor-input editor-loading">
            <SkeletonBlock shape="line" className="editor-loading-line" />
            <SkeletonBlock shape="line" />
            <span className="editor-loading-spinner">
              <Spinner label={t.readingPurpose} />
            </span>
          </div>
        ) : (
          <textarea
            id={`${ids}-purpose-input`}
            className="editor-input editor-text"
            rows={3}
            value={purpose.value}
            disabled={busy || !purposeReady}
            aria-describedby={`${ids}-purpose`}
            onChange={(event) => purpose.update(event.target.value)}
          />
        )}
        <span id={`${ids}-purpose`} className="editor-hint">
          {t.purposeHint}
        </span>
        {overview.isError && !purposeReady && (
          <ProblemText
            className="editor-problem"
            role="alert"
            detail={errorDetail(overview.error)}
            action={
              <>
                {" "}
                <Button onClick={() => overview.refetch()}>{t.retry}</Button>
              </>
            }
          >
            {failureSentence(t.cannotReadPurpose, overview.error, locale)}
          </ProblemText>
        )}
      </div>
      {save.isError && (
        <ProblemText className="editor-problem" role="alert" detail={errorDetail(save.error)}>
          {failureSentence(t.cannotSave, save.error, locale)}
        </ProblemText>
      )}
      <div className="editor-actions">
        <Button variant="ghost" onClick={onClose} disabled={busy}>
          {t.cancel}
        </Button>
        <Button variant="tonal" type="submit" pending={busy}>
          {t.save}
        </Button>
      </div>
    </form>
  );
}
