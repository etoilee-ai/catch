import { useQuery } from "@tanstack/react-query";
import { useState, type Ref } from "react";

import { errorDetail, knownErrorMessage, type ChatDetail, type ChatEntry } from "../../../api";
import { chatKeys } from "../../../queries/chat";
import type { FileScope } from "./FileActions";
import { useLocale, useMessages } from "../../../lib/i18n";
import { PaneClose } from "../../../shared/PaneClose";
import { usePendingAction } from "../../../shared/pending";
import { Button } from "../../../shared/Button";
import { ProblemText } from "../../../widgets/ProblemText";
import { messages } from "./messages";

type OriginalImage = {
  scope: FileScope;
  entry: ChatEntry;
  load: () => Promise<ImageSource>;
  required: boolean;
  refresh: (() => Promise<boolean | undefined>) | null;
};

export type ImageSource = { src: string } | { problem: "invalid" | "too_large" };

/** Build a data URL from the core's validated image view. */
export function imageSource({ view }: ChatDetail): ImageSource {
  if (view.kind === "image") return { src: `data:${view.mime_type};base64,${view.data}` };
  return { problem: view.kind === "invalid_image" ? view.reason : "invalid" };
}

/**
 * The full-size view of a transcript image. When the transcript shows a thumbnail, the original
 * is read only while the viewer is open, and the thumbnail stands in until it arrives.
 */
export function MessageImageViewer({
  ref,
  name,
  src,
  original,
  open,
  close,
  onClose,
}: {
  ref: Ref<HTMLDialogElement>;
  name: string;
  src: string | null;
  original: OriginalImage;
  open: boolean;
  close: () => void;
  onClose: () => void;
}) {
  const t = useMessages(messages);
  return (
    <dialog className="message-image-viewer" ref={ref} aria-label={t.imagePreview(name)} onClose={onClose}>
      <div className="message-image-viewer-head">
        <span>{name}</span>
        <PaneClose label={t.closeImage} onClose={close} />
      </div>
      {open && <ViewerContent name={name} src={src} original={original} />}
    </dialog>
  );
}

function ViewerContent({
  name,
  src,
  original,
}: {
  name: string;
  src: string | null;
  original: OriginalImage;
}) {
  const t = useMessages(messages);
  const locale = useLocale();
  const [broken, setBroken] = useState<string | null>(null);
  const query = useQuery({
    queryKey: chatKeys.imageOriginal(original.scope, original.entry),
    queryFn: async ({ signal }) => {
      const image = await original.load();
      signal.throwIfAborted();
      return image;
    },
    enabled: original.required,
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  });
  const retry = usePendingAction(async () => {
    if (original.refresh && !(await original.refresh())) return;
    await query.refetch();
  });
  const full = query.data && "src" in query.data ? query.data.src : src;

  const problem = query.data && "problem" in query.data ? query.data.problem : null;
  const failure = query.isError
    ? t.imageReadFailed(knownErrorMessage(query.error, locale))
    : problem === "too_large"
      ? t.imageTooLarge
      : problem === "invalid" || (full !== null && full === broken)
        ? t.imageInvalid
        : null;
  return (
    <>
      {full !== null && <img src={full} alt={name} onError={() => setBroken(full)} />}
      {failure !== null ? (
        <div className="message-image-fallback">
          <ProblemText detail={query.isError ? errorDetail(query.error) : null}>{failure}</ProblemText>
          {!original.refresh && original.required && <p>{t.frozenHistoryHint}</p>}
          <Button
            pending={retry.pending || query.isFetching}
            onClick={(event) => {
              // The recovery action disappears on success; keep focus inside the open dialog.
              event.currentTarget
                .closest("dialog")
                ?.querySelector<HTMLButtonElement>(".pane-close")
                ?.focus({ preventScroll: true });
              retry.start();
            }}
          >
            {original.refresh ? t.refreshHistory : t.retry}
          </Button>
        </div>
      ) : full === null ? (
        <p className="message-image-status" role="status">
          {t.imageLoading}
        </p>
      ) : null}
    </>
  );
}
