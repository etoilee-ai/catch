import type { Artifact } from "../../../api";
import { useMessages } from "../../../lib/i18n";
import { artifactTitle, extension } from "../../../shared/files";
import { FileBadge } from "../../../shared/marks";
import { messages } from "./messages";

export function ArtifactCard({
  artifact,
  onPreview,
  highlighted = false,
}: {
  artifact: Artifact;
  highlighted?: boolean;
  onPreview?: (path: string) => void;
}) {
  const t = useMessages(messages);
  return (
    <button
      type="button"
      className="message-artifact"
      data-artifact-target={highlighted || undefined}
      title={t.previewHere}
      onClick={() => onPreview?.(artifact.path)}
      disabled={onPreview === undefined}
    >
      <FileBadge kind={artifact.kind} label={extension(artifact.path, artifact.kind)} small />
      <span className="message-artifact-title">{artifactTitle(artifact)}</span>
      <span className="message-artifact-go">{t.toPreview}</span>
    </button>
  );
}
