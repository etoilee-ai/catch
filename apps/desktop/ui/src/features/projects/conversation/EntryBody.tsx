import type { ChatDetail } from "../../../api";
import { useCallback, useRef, useState, type ReactNode } from "react";

import { useApi, type ChatEntry, knownErrorMessage, errorDetail } from "../../../api";
import { useLocale, useMessages } from "../../../lib/i18n";
import { Button } from "../../../shared/Button";
import { MessageMarkdown, type OpenFileReference } from "./MessageMarkdown";
import { EntryCopyButton } from "./EntryCopyButton";
import { FileActions, type FileScope } from "./FileActions";
import { MessageImage } from "./MessageImage";
import { messages } from "./messages";
import { toolLabel } from "./toolPresentation";
import { ToolEntryContent, ToolInvocation } from "./ToolInvocation";
import { useEntryDetail } from "./useEntryDetail";
import { ProblemText } from "../../../widgets/ProblemText";

export function EntryBody({
  entry,
  images,
  imagesVisible = true,
  running,
  ongoing,
  loadDetail,
  files,
  heading,
  onOpenReference,
}: {
  entry: ChatEntry;
  images?: ChatEntry[];
  imagesVisible?: boolean;
  running: boolean;
  ongoing: boolean;
  loadDetail: (id: string, expectedRevision?: string) => Promise<ChatDetail>;
  files: FileScope;
  heading?: ReactNode;
  onOpenReference?: OpenFileReference;
}) {
  const api = useApi();
  const t = useMessages(messages);
  const locale = useLocale();
  const imageOnly =
    entry.kind === "tool" &&
    (images?.length ?? 0) > 0 &&
    entry.text === "" &&
    entry.detail_bytes === 0 &&
    entry.unavailable_bytes === 0;
  const {
    detail,
    outdated,
    canLoadOutput,
    busy,
    reading,
    error,
    technical,
    copied,
    diagnosticsCopied,
    load,
    copy,
  } = useEntryDetail(entry, files, loadDetail, ongoing);
  const [linkError, setLinkError] = useState<{ error: unknown } | null>(null);
  const head = useRef<HTMLDivElement>(null);
  const restoreCopyFocus = useCallback(() => {
    head.current?.querySelector<HTMLButtonElement>("[data-entry-copy]")?.focus({ preventScroll: true });
  }, []);
  const latestLinkOpen = useRef(0);
  const openLink = useCallback(
    async (url: string) => {
      const request = ++latestLinkOpen.current;
      setLinkError(null);
      try {
        await api.openExternalUrl(url);
      } catch (e) {
        if (request === latestLinkOpen.current) setLinkError({ error: e });
      }
    },
    [api],
  );
  let body: ReactNode;
  if (entry.notice) body = <p>{entryNoticeBody(entry.notice, t)}</p>;
  else if (entry.kind === "image")
    body = <MessageImage entry={entry} loadDetail={loadDetail} files={files} />;
  else if (entry.kind === "tool")
    body = imageOnly ? (
      <ToolInvocation entry={entry} />
    ) : (
      <ToolEntryContent
        entry={entry}
        detail={detail}
        outdated={outdated}
        load={load}
        copyDiagnostics={() => copy(true)}
        diagnosticsCopied={diagnosticsCopied}
        restoreCopyFocus={restoreCopyFocus}
      />
    );
  else if (entry.unavailable_bytes > 0) body = <p>{t.unavailable(entry.unavailable_bytes)}</p>;
  else
    body = (
      <MessageMarkdown
        entry={entry}
        running={running}
        onOpenLink={openLink}
        onOpenReference={onOpenReference}
      />
    );
  const copyButton =
    !entry.notice &&
    entry.unavailable_bytes === 0 &&
    !imageOnly &&
    entry.kind !== "image" &&
    (entry.kind !== "user" || entry.text !== "") ? (
      <EntryCopyButton copied={copied} copy={() => copy()} />
    ) : null;
  return (
    <>
      {(heading || copyButton) && (
        <div className={heading ? "message-head" : "message-tool-copy"} ref={head}>
          {heading}
          {copyButton}
        </div>
      )}
      <div className="message-text">
        {imagesVisible && images && images.length > 0 && (
          <EntryImages entry={entry} images={images} loadDetail={loadDetail} files={files} />
        )}
        {body}
        {reading && (
          <p role="status" aria-label={t.readingOutput}>
            {t.loading}
          </p>
        )}
        {(canLoadOutput || entry.paths.length > 0) && (
          <div className="message-actions">
            {canLoadOutput && (
              // Any read of the body, not only this button's, says so in the line above; the button
              // waits with it and keeps its words.
              <Button small variant="ghost" onClick={() => void load()} disabled={busy}>
                {outdated ? t.refreshOutput : t.full}
              </Button>
            )}
            {entry.paths.map((path) => (
              <FileActions key={path} path={path} scope={files} />
            ))}
          </div>
        )}
        {error && (
          <ProblemText
            role="alert"
            detail={technical}
            action={files.runtimeId && entry.id.startsWith("source/") && <> {t.frozenHistoryHint}</>}
          >
            {error}
          </ProblemText>
        )}
        {linkError && (
          <ProblemText role="alert" detail={errorDetail(linkError.error)}>
            {t.linkOpenFailed(knownErrorMessage(linkError.error, locale))}
          </ProblemText>
        )}
      </div>
    </>
  );
}

function EntryImages({
  entry,
  images,
  loadDetail,
  files,
}: {
  entry: ChatEntry;
  images: ChatEntry[];
  loadDetail: (id: string, expectedRevision?: string) => Promise<ChatDetail>;
  files: FileScope;
}) {
  const t = useMessages(messages);
  return (
    <div className="message-images">
      {images.map((image) => (
        <MessageImage
          key={image.id}
          entry={entry.kind === "tool" ? { ...image, title: image.title || toolLabel(entry, t) } : image}
          compact={entry.kind === "tool"}
          loadDetail={loadDetail}
          files={files}
        />
      ))}
    </div>
  );
}

function entryNoticeBody(notice: NonNullable<ChatEntry["notice"]>, t: (typeof messages)["en"]): string {
  switch (notice.kind) {
    case "record_too_large":
      return t.recordTooLargeBody(notice.bytes);
  }
  return notice.kind satisfies never;
}
