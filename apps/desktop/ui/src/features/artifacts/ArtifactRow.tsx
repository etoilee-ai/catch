import { ArtifactSourceHint } from "../../shared/ArtifactSourceHint";
import "./ArtifactUses.css";

import { useId, useState, type ReactNode } from "react";

import { BodyExcerpt } from "../../shared/BodyExcerpt";
import { Highlighted } from "../../shared/Highlighted";
import type { Artifact, ArtifactHit } from "../../api";
import { useMessages } from "../../lib/i18n";
import { isWindows } from "../../lib/platform";
import { ArtifactPromptTooltip } from "../../shared/ArtifactPromptTooltip";
import { FolderIcon, Icon } from "../../shared/Icon";
import { usePendingAction } from "../../shared/pending";
import { Spinner } from "../../shared/Spinner";
import { FileBadge, ProjectSquare } from "../../shared/marks";
import { Tooltip } from "../../shared/Tooltip";
import { artifactTitle, directory, extension, fileName } from "../../shared/files";
import { messages } from "./messages";

/** The file actions a row offers; each reports its own failure to the page and settles after. */
export interface FileActions {
  open: (path: string) => Promise<void>;
  reveal: (path: string) => Promise<void>;
}

type RowProps = {
  artifact: Artifact;
  hit?: ArtifactHit;
  project: { label: string; color: string | null };
  agent: string;
  actions: FileActions;
  selected: boolean;
  onPreview: (trigger: HTMLButtonElement) => void;
  onOpenConversation: (trigger: HTMLButtonElement) => void;
};

export function ArtifactRow({
  artifact,
  hit,
  project,
  agent,
  actions,
  selected,
  onPreview,
  onOpenConversation,
}: RowProps) {
  const t = useMessages(messages);
  const [usesOpen, setUsesOpen] = useState(false);
  const uses = artifact.references.length;
  return (
    <li className="artifact" data-selected={selected || undefined}>
      <div className="artifact-row">
        <ArtifactOpen
          artifact={artifact}
          hit={hit}
          project={project}
          selected={selected}
          onPreview={onPreview}
        />
        <ArtifactOrigin {...project} agent={agent} source={artifact.source} />
        {uses > 0 ? (
          <Tooltip hint placement="above" content={t.uses(uses)} className="artifact-uses-anchor">
            {() => (
              <button
                type="button"
                className="artifact-uses"
                aria-expanded={usesOpen}
                aria-label={t.uses(uses)}
                onClick={() => setUsesOpen(!usesOpen)}
              >
                <Icon size={13} stroke={1.8}>
                  <path d="M10 13a4 4 0 0 0 6 .5l3-3a4 4 0 0 0-6-6l-1 1M14 11a4 4 0 0 0-6-.5l-3 3a4 4 0 0 0 6 6l1-1" />
                </Icon>
                {uses}
              </button>
            )}
          </Tooltip>
        ) : (
          <span className="artifact-uses-none" />
        )}
        <RevealButton path={artifact.path} missing={artifact.missing} reveal={actions.reveal} />
        <Tooltip hint content={t.openConversation} className="artifact-conversation-anchor">
          {() => (
            <button
              type="button"
              className="artifact-icon-button"
              aria-label={t.openConversation}
              onClick={(event) => onOpenConversation(event.currentTarget)}
            >
              <Icon size={14} stroke={1.8}>
                <path d="M5 5h14v10H9l-4 4z" />
              </Icon>
            </button>
          )}
        </Tooltip>
      </div>
      {usesOpen && (
        <div className="artifact-uses-list">
          <div className="artifact-uses-head">
            {t.uses(uses)}
            <button type="button" className="artifact-collapse" onClick={() => setUsesOpen(false)}>
              {t.collapse}
            </button>
          </div>
          <ul>
            {artifact.references.map((used) => {
              const usedName = fileName(used.path);
              const usedPath = (
                <>
                  <span className="artifact-dir">
                    {used.path.slice(0, used.path.length - usedName.length)}
                  </span>
                  {usedName}
                </>
              );
              return (
                <li key={used.path} className="artifact-used">
                  <span className="artifact-used-type" aria-hidden="true">
                    {extension(used.path, "document")}
                  </span>
                  {used.missing ? (
                    <span className="artifact-used-path">{usedPath}</span>
                  ) : (
                    <OpenUsedButton path={used.path} title={t.open(usedName)} open={actions.open}>
                      {usedPath}
                    </OpenUsedButton>
                  )}
                  {used.missing && <span className="artifact-missing">{t.missing}</span>}
                  <RevealButton path={used.path} missing={used.missing} reveal={actions.reveal} small />
                </li>
              );
            })}
          </ul>
          {artifact.references_cut && <p className="artifact-uses-cut">{t.usesCut}</p>}
        </div>
      )}
    </li>
  );
}

function ArtifactPath({
  path,
  projectId,
  id,
  hit,
}: {
  path: string;
  projectId: string;
  id: string;
  hit?: ArtifactHit;
}) {
  return (
    <span className="artifact-path" dir="ltr" title={path} id={id}>
      {/* Put the ellipsis at the start of the directory while keeping the path in order. */}
      <span className="artifact-path-directory" dir="rtl">
        <bdi dir="ltr">{directory(path, projectId)}</bdi>
      </span>
      <bdi className="artifact-path-name" dir="ltr">
        {hit?.name === fileName(path) ? (
          <Highlighted text={hit.name} ranges={hit.highlights} />
        ) : (
          fileName(path)
        )}
      </bdi>
    </span>
  );
}

/** The project before the path, shown only beside the preview, where the project column is hidden. */
function PathProject({ label, color }: { label: string; color: string | null }) {
  return (
    <span className="artifact-path-project" title={label}>
      <ProjectSquare color={color} small />
      <span>{label}</span>
    </span>
  );
}

function ArtifactOrigin({
  label,
  color,
  agent,
  source,
}: {
  label: string;
  color: string | null;
  agent: string;
  source: Artifact["source"];
}) {
  return (
    <div className="artifact-origin">
      <ArtifactSourceHint source={source} />
      <span className="artifact-project">
        <ProjectSquare color={color} small />
        <span className="artifact-project-name" title={label}>
          {label}
        </span>
      </span>
      <span className="artifact-agent" title={agent}>
        {agent}
      </span>
    </div>
  );
}

function RevealButton({
  path,
  missing,
  reveal,
  small = false,
}: {
  path: string;
  missing: boolean;
  reveal: (path: string) => Promise<void>;
  small?: boolean;
}) {
  const t = useMessages(messages);
  // A press meanwhile does nothing; the button stays enabled so focus stays on it in a long list.
  const { pending, shown, start } = usePendingAction(() => reveal(path));
  const label = isWindows ? t.revealExplorer : t.revealFinder;
  return (
    <button
      type="button"
      className="artifact-icon-button"
      data-size={small ? "small" : undefined}
      aria-label={label}
      aria-busy={pending || undefined}
      aria-disabled={pending || undefined}
      title={label}
      disabled={missing}
      onClick={start}
    >
      {shown ? <Spinner /> : <FolderIcon small={small} />}
    </button>
  );
}

/** A file the artifact used, opened in its app; a spinner leads the path until the app answers. */
function OpenUsedButton({
  path,
  title,
  open,
  children,
}: {
  path: string;
  title: string;
  open: (path: string) => Promise<void>;
  children: ReactNode;
}) {
  const { pending, shown, start } = usePendingAction(() => open(path));
  return (
    <button
      type="button"
      className="artifact-used-path"
      title={title}
      aria-busy={pending || undefined}
      aria-disabled={pending || undefined}
      onClick={start}
    >
      {shown && (
        <span className="artifact-used-spinner">
          <Spinner />
        </span>
      )}
      {children}
    </button>
  );
}

function ArtifactOpen({
  artifact,
  hit,
  project,
  selected,
  onPreview,
}: Pick<RowProps, "artifact" | "hit" | "project" | "selected" | "onPreview">) {
  const t = useMessages(messages);
  const id = useId();
  const titleId = `${id}-title`;
  const pathId = `${id}-path`;
  const missingId = `${id}-missing`;
  const title = artifactTitle(artifact);
  const matchId = `${id}-match`;
  return (
    <ArtifactPromptTooltip
      className="artifact-said-anchor"
      prompt={artifact.prompt}
      color={project.color}
      hoverOnChild
    >
      {(promptId, hover) => (
        <button
          type="button"
          className="artifact-open"
          aria-current={selected ? "true" : undefined}
          aria-labelledby={titleId}
          aria-describedby={[
            hit?.body ? matchId : undefined,
            pathId,
            artifact.missing ? missingId : undefined,
            promptId,
          ]
            .filter(Boolean)
            .join(" ")}
          onClick={(event) => onPreview(event.currentTarget)}
        >
          <FileBadge kind={artifact.kind} label={extension(artifact.path, artifact.kind)} />
          <span className="artifact-main">
            <span
              className="artifact-title"
              id={titleId}
              data-missing={artifact.missing || undefined}
              title={title}
              {...hover}
            >
              {hit?.name === title ? <Highlighted text={title} ranges={hit.highlights} /> : title}
            </span>
            {hit?.body && (
              <span id={matchId} className="artifact-excerpt">
                <BodyExcerpt body={hit.body} />
              </span>
            )}
            <span className="artifact-details">
              <PathProject {...project} />
              <ArtifactPath
                path={artifact.path}
                projectId={artifact.project_id}
                id={pathId}
                hit={hit?.name === title ? undefined : hit}
              />
              {artifact.missing && (
                <span className="artifact-missing" id={missingId}>
                  {t.missing}
                </span>
              )}
            </span>
          </span>
        </button>
      )}
    </ArtifactPromptTooltip>
  );
}
