import { ArtifactWriteHistory } from "./ArtifactWriteHistory";
import { ArtifactSourceHint } from "../shared/ArtifactSourceHint";
import { useMutation, useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { useCallback, useEffect, useLayoutEffect, useRef, type ReactNode } from "react";

import {
  errorMessage,
  isFileMissing,
  isFileNotAllowed,
  isNotOpenable,
  useApi,
  type Artifact,
  type ArtifactPreview,
  type ArtifactWrite,
  type Project,
  errorDetail,
} from "../api";
import { useLocale, useMessages } from "../lib/i18n";
import { isWindows } from "../lib/platform";
import { artifactKeys, artifactPreviewQuery, artifactHistoryQuery } from "../queries/artifacts";
import { Button } from "../shared/Button";
import { artifactTitle, extension, fileName } from "../shared/files";
import { Icon } from "../shared/Icon";
import { previewLocation, type BodyMatch } from "./previewLocation";
import { PreviewDocument } from "./PreviewDocument";
import { PreviewDetails } from "./PreviewDetails";
import { ProjectSquare } from "../shared/marks";
import { SkeletonRows } from "../shared/states";
import { ProblemText } from "./ProblemText";
import { ReadError } from "./ReadError";
import { Tooltip } from "../shared/Tooltip";
import { ArtifactWebPreview } from "./ArtifactWebPreview";
import { DocumentPreviewCard } from "./DocumentPreviewCard";
import { FileTextPreview } from "./FileTextPreview";
import { PaneClose } from "../shared/PaneClose";
import { previewMessages } from "./artifactPreviewMessages";
import "./ArtifactPreviewPane.css";

/** How many rows of a table the preview shows; the whole table is its own app's to show. */
const SHEET_ROWS = 20;

type PreviewFile = Pick<
  Artifact,
  "source" | "path" | "kind" | "title" | "agent" | "session_id" | "project_id" | "missing" | "written_at"
> & { body?: BodyMatch };

/**
 * One artifact in a reading pane: which project and
 * conversation wrote it, its title, type and path, a way to it in Finder or its own app, and what
 * it holds as far as Catch can show it here without running anything: a document rendered, the
 * first rows of a table, a picture, or a web page drawn in a frame that runs none of its scripts.
 */
export function ArtifactPreviewPane({
  artifact,
  project,
  conversation,
  onOpenConversation,
  onClose,
  fromArtifacts = false,
}: {
  artifact: PreviewFile;
  project: (Pick<Project, "id" | "color"> & { label: string }) | undefined;
  /** The name of the conversation that wrote it, when the page has it. */
  conversation: string | null;
  onOpenConversation: (trigger: HTMLButtonElement, write?: ArtifactWrite) => void;
  onClose: () => void;
  fromArtifacts?: boolean;
}) {
  const api = useApi();
  const queryClient = useQueryClient();
  const t = useMessages(previewMessages);
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    if (fromArtifacts) heading.current?.focus({ preventScroll: true });
  }, [fromArtifacts]);
  const preview = useQuery({ ...artifactPreviewQuery(api, artifact.path), enabled: !artifact.missing });
  const refreshMissing = useCallback(
    (error: unknown) => {
      if (fromArtifacts && !artifact.missing && isFileMissing(error)) {
        void queryClient.invalidateQueries({ queryKey: artifactKeys.all });
      }
    },
    [artifact.missing, fromArtifacts, queryClient],
  );
  useEffect(() => refreshMissing(preview.error), [preview.error, refreshMissing]);
  const reveal = useMutation({
    mutationFn: () => api.revealArtifact(artifact.path),
    onError: refreshMissing,
  });
  const open = useMutation({ mutationFn: () => api.openArtifact(artifact.path), onError: refreshMissing });
  const failed = reveal.error ?? open.error;
  const missing = artifact.missing || [preview.error, reveal.error, open.error].some(isFileMissing);
  const canOpen = !missing && !open.isPending;
  const openFile = () => open.mutate();
  const ext = extension(artifact.path, artifact.kind);
  const title = artifactTitle(artifact);
  const writes = useQuery(artifactHistoryQuery(api, artifact.path));
  const sourceTitle =
    writes.data?.writes.find(
      (write) => write.agent === artifact.agent && write.session_id === artifact.session_id,
    )?.title ?? conversation;
  const trail = (
    <PreviewTrail
      project={project}
      conversation={sourceTitle}
      source={artifact.source}
      fromArtifacts={fromArtifacts}
      onOpenConversation={onOpenConversation}
    />
  );
  const pathLabel = (
    <p className="preview-path" title={artifact.path}>
      {inProject(artifact.path, artifact.project_id)}
    </p>
  );
  const revealAction = (
    <Button small variant="ghost" pending={reveal.isPending} onClick={() => reveal.mutate()}>
      {isWindows ? t.revealExplorer : t.revealFinder}
    </Button>
  );
  const openIcon = (
    <Icon size={14}>
      <path d="M13 5h6v6m0-6-8 8m-1-7H5v13h13v-5" />
    </Icon>
  );
  return (
    <section
      className="pane preview-pane"
      aria-label={t.preview}
      data-from-artifacts={fromArtifacts || undefined}
    >
      <header className="preview-header">
        <div className="preview-toolbar">
          <div className="preview-title">
            <h2 ref={heading} tabIndex={fromArtifacts ? -1 : undefined} title={title}>
              {title}
            </h2>
            <span className="preview-ext">{ext}</span>
          </div>
          <div className="preview-actions">
            {fromArtifacts ? (
              <Button
                small
                variant="ghost"
                pending={open.isPending}
                disabled={missing}
                icon={openIcon}
                aria-label={t.openDefault}
                title={t.openDefault}
                onClick={openFile}
              >
                {t.external}
              </Button>
            ) : (
              <PreviewAction
                label={t.openDefault}
                pending={open.isPending}
                disabled={missing}
                onClick={openFile}
              >
                {openIcon}
              </PreviewAction>
            )}
            <PreviewDetails artifact={artifact}>
              {!missing && pathLabel}
              {!missing && !failed && revealAction}
            </PreviewDetails>
            <PaneClose label={fromArtifacts ? t.close : t.closeTimeline} onClose={onClose} />
          </div>
        </div>
        {missing && pathLabel}
        <ArtifactSourceHint source={artifact.source} />
        <div className="preview-source-row">{trail}</div>
        {failed !== null && !missing && revealAction}
        {failed !== null && !missing && <ActionProblem error={failed} path={artifact.path} />}
      </header>
      <ArtifactWriteHistory
        key={artifact.path}
        artifact={artifact}
        sourceTitle={sourceTitle}
        onOpen={onOpenConversation}
      >
        <PreviewBody
          artifact={artifact}
          preview={preview}
          missing={missing}
          fromArtifacts={fromArtifacts}
          canOpen={canOpen}
          openFile={openFile}
        />
      </ArtifactWriteHistory>
    </section>
  );
}

function PreviewBody({
  artifact,
  preview,
  missing,
  fromArtifacts,
  canOpen,
  openFile,
}: {
  artifact: PreviewFile;
  preview: UseQueryResult<ArtifactPreview>;
  missing: boolean;
  fromArtifacts: boolean;
  canOpen: boolean;
  openFile: () => void;
}) {
  const t = useMessages(previewMessages);
  const ext = extension(artifact.path, artifact.kind);
  const title = artifactTitle(artifact);
  let body: ReactNode;
  let documentText: string | undefined;
  let plainText = false;
  let limit: string | undefined;
  if (missing)
    body = (
      <p className="preview-note" role="status">
        {t.fileMissing}
      </p>
    );
  else if (preview.isPending) body = <SkeletonRows count={6} label={t.readingPreview} />;
  else if (preview.isError) body = <PreviewFailure error={preview.error} onRetry={() => preview.refetch()} />;
  else if (preview.data.kind === "image")
    body = (
      <div className="preview-image">
        <img src={preview.data.data_url} alt={title} />
      </div>
    );
  else if (preview.data.kind === "document_unavailable")
    body = (
      <DocumentPreviewCard
        path={artifact.path}
        failure={preview.data}
        canOpen={canOpen}
        onOpen={openFile}
        onRetry={() => preview.refetch()}
      />
    );
  else if (preview.data.kind === "document") {
    documentText = preview.data.text;
    limit = ext === "XLSX" ? t.documentSheetNote : t.documentNote;
    if (preview.data.truncated) limit += ` ${t.truncated}`;
  } else if (preview.data.kind === "unavailable") limit = t.unavailable;
  else {
    const { text, truncated } = preview.data;
    if (ext === "CSV" || ext === "TSV") {
      const rows = parseRows(text, ext === "TSV" ? "\t" : ",");
      body = <Sheet rows={rows.slice(0, SHEET_ROWS)} />;
      if (rows.length > SHEET_ROWS) limit = t.sheetNote(SHEET_ROWS);
    } else if (ext === "HTML" || ext === "HTM") {
      body = (
        <ArtifactWebPreview path={artifact.path} text={text} title={title} fromArtifacts={fromArtifacts} />
      );
      limit = t.webFull;
    } else if (ext === "MD" || ext === "MARKDOWN") {
      documentText = text;
    } else {
      plainText = true;
      const target = previewLocation(text, artifact.body);
      const line = target && text.slice(0, target.index).split("\n").length;
      body = <FileTextPreview path={artifact.path} text={text} selectedLine={line} wrap />;
    }
    if (truncated) limit = limit === undefined ? t.truncated : `${limit} ${t.truncated}`;
  }
  const note = limit !== undefined && (
    <p className="preview-note">
      {limit}{" "}
      <button type="button" className="preview-note-action" disabled={!canOpen} onClick={openFile}>
        {t.openDefault}
      </button>
    </p>
  );
  if (documentText !== undefined) {
    const identity = JSON.stringify([artifact.path, artifact.written_at]);
    return (
      <PreviewDocument
        key={identity}
        identity={identity}
        title={title}
        text={documentText}
        match={artifact.body}
      >
        {note}
      </PreviewDocument>
    );
  }
  return (
    <div className="preview-body" data-plain-text={plainText || undefined}>
      {body}
      {note}
    </div>
  );
}

function PreviewTrail({
  source,
  project,
  conversation,
  fromArtifacts,
  onOpenConversation,
}: {
  source: Artifact["source"];
  project: (Pick<Project, "id" | "color"> & { label: string }) | undefined;
  conversation: string | null;
  fromArtifacts: boolean;
  onOpenConversation: (trigger: HTMLButtonElement, write?: ArtifactWrite) => void;
}) {
  const t = useMessages(previewMessages);
  return (
    <div className="preview-trail">
      {project !== undefined && (
        <>
          <ProjectSquare color={project.color} small />
          <span className="preview-project" title={project.id || undefined}>
            {project.label}
          </span>
        </>
      )}
      {conversation !== null && (
        <>
          {project !== undefined && (
            <span className="preview-slash" aria-hidden="true">
              /
            </span>
          )}
          <span>{source === "session_window" ? t.relatedConversation : t.sourceConversation}</span>
          <button
            type="button"
            className="preview-conversation"
            aria-label={fromArtifacts ? t.openLinkedConversation : undefined}
            title={fromArtifacts ? conversation : t.openConversation}
            onClick={(event) => onOpenConversation(event.currentTarget)}
          >
            {conversation}
          </button>
        </>
      )}
    </div>
  );
}

function PreviewAction({
  label,
  pending,
  disabled,
  onClick,
  children,
}: {
  label: string;
  pending: boolean;
  disabled: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Tooltip hint content={label}>
      {() => (
        <Button
          small
          variant="ghost"
          data-icon-only=""
          aria-label={label}
          pending={pending}
          disabled={disabled}
          icon={children}
          onClick={onClick}
        />
      )}
    </Tooltip>
  );
}

/** Where a file is inside its project, as the design writes it; elsewhere, its whole path. */
function inProject(path: string, projectId: string): string {
  const root = projectId.replace(/[/\\]+$/u, "");
  const rest = path.slice(root.length);
  return root !== "" && path.startsWith(root) && /^[/\\]/u.test(rest) ? rest.slice(1) : path;
}

/** The first rows of a table, as plain cells: what the user needs to recognise it. */
function Sheet({ rows }: { rows: string[][] }) {
  const columns = Math.max(1, ...rows.map((row) => row.length));
  const [header, ...body] = rows;
  return (
    <div className="preview-sheet">
      <table>
        {header && (
          <thead>
            <tr>
              {Array.from({ length: columns }, (_, cell) => (
                <th key={cell} scope="col">
                  {header[cell] ?? ""}
                </th>
              ))}
            </tr>
          </thead>
        )}
        <tbody>
          {body.map((row, index) => (
            <tr key={index}>
              {Array.from({ length: columns }, (_, cell) => (
                <td key={cell}>{row[cell] ?? ""}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * Rows of comma (or tab) separated text, with quoted cells that hold separators, quotes and line
 * breaks, as spreadsheet apps write them.
 */
function parseRows(text: string, separator: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]!;
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"' && cell === "") quoted = true;
    else if (char === separator) {
      row.push(cell);
      cell = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[index + 1] === "\n") index += 1;
      rows.push([...row, cell]);
      row = [];
      cell = "";
    } else cell += char;
  }
  if (cell !== "" || row.length > 0) rows.push([...row, cell]);
  return rows;
}

/** Why opening or revealing the file failed; the system's own words only when Catch has no step. */
function ActionProblem({ error, path }: { error: unknown; path: string }) {
  const t = useMessages(previewMessages);
  const locale = useLocale();
  if (isNotOpenable(error)) {
    return (
      <p className="preview-problem" role="alert">
        {t.notOpenable(fileName(path), isWindows)}
      </p>
    );
  }
  return (
    <ProblemText className="preview-problem" role="alert" detail={errorDetail(error)}>
      {errorMessage(error, locale)}
    </ProblemText>
  );
}

/**
 * Why the file could not be read, and the step that helps. When macOS refused Catch the file's
 * folder (ADR-0011), reading again fails the same way until the user turns it on in System
 * Settings, so that is offered rather than a retry.
 */
function PreviewFailure({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const api = useApi();
  const t = useMessages(previewMessages);
  const locale = useLocale();
  const settings = useMutation({ mutationFn: () => api.openPrivacySettings() });
  if (!isFileNotAllowed(error)) {
    return <ReadError title={t.cannotPreview} error={error} onRetry={onRetry} />;
  }
  return (
    <div className="preview-note" role="status">
      <ProblemText detail={settings.isError ? errorDetail(settings.error) : null}>
        {settings.isError ? errorMessage(settings.error, locale) : t.notAllowed}
      </ProblemText>
      <Button pending={settings.isPending} onClick={() => settings.mutate()}>
        {t.openSettings}
      </Button>
    </div>
  );
}
