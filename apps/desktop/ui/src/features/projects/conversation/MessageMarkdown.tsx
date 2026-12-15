import type { ChatEntry } from "../../../api";
import { MarkdownContent } from "../../../shared/MarkdownContent";
import type { MarkdownFileReference } from "../../../shared/markdownFileReferences";

export type OpenFileReference = (
  entryId: string,
  reference: MarkdownFileReference,
  trigger: HTMLButtonElement,
) => void;

/** Only authored messages receive a local-reference capability; output and carried context do not. */
export function MessageMarkdown({
  entry,
  running,
  onOpenLink,
  onOpenReference,
}: {
  entry: ChatEntry;
  running: boolean;
  onOpenLink: (url: string) => void;
  onOpenReference?: OpenFileReference;
}) {
  if (entry.kind === "user" && entry.text === "") return null;
  return (
    <MarkdownContent
      text={entry.text}
      className={entry.kind === "user" ? "message-said" : undefined}
      streaming={running && entry.kind !== "user"}
      preserveSource={entry.kind === "user"}
      onOpenLink={onOpenLink}
      onOpenFile={
        onOpenReference && (entry.kind === "user" || entry.kind === "assistant")
          ? (reference, trigger) => onOpenReference(entry.id, reference, trigger)
          : undefined
      }
    />
  );
}
