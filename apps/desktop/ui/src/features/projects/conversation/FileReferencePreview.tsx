import { useMutation, useQuery, type UseQueryResult } from "@tanstack/react-query";
import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from "react";

import { errorDetail, errorMessage, useApi, type ChatFilePreview, type ChatFileScope } from "../../../api";
import { useLocale, useMessages } from "../../../lib/i18n";
import { chatReferencePreviewQuery } from "../../../queries/chat";
import { Button } from "../../../shared/Button";
import { PaneClose } from "../../../shared/PaneClose";
import { SkeletonRows } from "../../../shared/states";
import { ProblemText, CopyableErrorState } from "../../../widgets/ProblemText";
import type { MarkdownFileReference } from "../../../shared/markdownFileReferences";
import { fileReferenceMessages } from "./fileReferenceMessages";
import { FileTextPreview } from "../../../widgets/FileTextPreview";
import "./FileReferencePreview.css";

export interface FileReferenceSelection {
  activation: string;
  scope: ChatFileScope;
  entryId: string;
  reference: MarkdownFileReference;
  trigger: HTMLButtonElement;
}

function usePreviewRecovery(
  preview: UseQueryResult<ChatFilePreview>,
  dialog: RefObject<HTMLDialogElement | null>,
  clearBrokenImage: () => void,
) {
  const [retrying, setRetrying] = useState(false);
  const [failure, setFailure] = useState<{ error: unknown } | null>(null);
  // A background fetch without cached data clears Query's error before it has a replacement.
  if (preview.isError && (!failure || failure.error !== preview.error)) setFailure({ error: preview.error });
  else if (preview.isSuccess && failure) setFailure(null);
  const retry = () => {
    dialog.current?.querySelector<HTMLButtonElement>(".pane-close")?.focus({ preventScroll: true });
    setRetrying(true);
    // An explicit retry can adopt an already-running background read without another IPC call.
    void preview.refetch({ cancelRefetch: false }).then((result) => {
      if (result.isSuccess) clearBrokenImage();
      setRetrying(false);
    });
  };
  return { failure, retry, retrying, waiting: retrying || (preview.isPending && !failure) };
}

function useRetiringErrorFocus(dialog: RefObject<HTMLDialogElement | null>) {
  const owner = useRef(false);
  const errorView = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    owner.current = true;
    return () => {
      owner.current = false;
    };
  }, []);
  return useCallback(
    (node: HTMLDivElement | null) => {
      // The ref detaches before DOM removal; transfer only focus this live inspector still owns.
      if (
        !node &&
        owner.current &&
        dialog.current?.open &&
        errorView.current?.contains(document.activeElement)
      )
        dialog.current.querySelector<HTMLButtonElement>(".pane-close")?.focus({ preventScroll: true });
      errorView.current = node;
    },
    [dialog],
  );
}

/** A temporary inspector of the current file; it owns no artifact or external-open permission. */
export function FileReferencePreview({
  selection,
  onClose,
  fallback,
}: {
  selection: FileReferenceSelection;
  onClose: () => void;
  fallback: RefObject<HTMLDivElement | null>;
}) {
  const api = useApi();
  const t = useMessages(fileReferenceMessages);
  const locale = useLocale();
  const dialog = useRef<HTMLDialogElement>(null);
  const [failedImage, setFailedImage] = useState<string | null>(null);
  const { scope, entryId, reference, activation } = selection;
  const preview = useQuery(
    chatReferencePreviewQuery(api, scope, entryId, reference.target, reference.kind, activation),
  );
  const copy = useMutation({ mutationFn: (path: string) => api.chatCopy(path) });
  const data = preview.isSuccess ? preview.data : undefined;
  const brokenImage = !!data?.image_data_url && failedImage === data.image_data_url;
  const recovery = usePreviewRecovery(preview, dialog, () => setFailedImage(null));
  const errorView = useRetiringErrorFocus(dialog);
  const error = recovery.failure
    ? errorMessage(recovery.failure.error, locale)
    : brokenImage
      ? t.imageFailed
      : null;
  useLayoutEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal();
  }, []);
  const close = () => dialog.current?.close();
  const position = data?.requested.line ? t.position(data.requested.line, data.requested.column) : null;
  return (
    <dialog
      className="file-reference-preview"
      ref={dialog}
      aria-label={t.current}
      onClose={() => {
        onClose();
        if (selection.trigger.isConnected) selection.trigger.focus({ preventScroll: true });
        else fallback.current?.focus({ preventScroll: true });
      }}
    >
      <header className="file-reference-header">
        <div className="file-reference-toolbar">
          <h2>{t.current}</h2>
          <Button
            small
            variant="ghost"
            pending={copy.isPending}
            disabled={!data}
            onClick={() => data && copy.mutate(data.path)}
          >
            {t.copy}
          </Button>
          <PaneClose label={t.close} onClose={close} />
        </div>
        <p className="file-reference-path">{data?.path ?? reference.target}</p>
        {position && <p className="file-reference-position">{position}</p>}
        {copy.isSuccess && copy.variables === data?.path && (
          <p className="file-reference-note" role="status">
            {t.copied}
          </p>
        )}
        {copy.isError && copy.variables === data?.path && (
          <ProblemText className="file-reference-note" role="alert" detail={errorDetail(copy.error)}>
            {errorMessage(copy.error, locale)}
          </ProblemText>
        )}
      </header>
      <div className="file-reference-body">
        {recovery.waiting ? (
          <>
            {recovery.retrying && (
              <p className="file-reference-note" role="status">
                {t.loading}
              </p>
            )}
            <SkeletonRows count={4} label={t.loading} />
          </>
        ) : error !== null ? (
          <div ref={errorView}>
            <CopyableErrorState
              title={t.failed}
              detail={error}
              technical={recovery.failure ? errorDetail(recovery.failure.error) : null}
              onRetry={recovery.retry}
            />
          </div>
        ) : data?.image_data_url ? (
          <img
            className="file-reference-image"
            src={data.image_data_url}
            alt={t.image}
            onError={(event) => setFailedImage(event.currentTarget.getAttribute("src"))}
          />
        ) : (
          data && (
            <>
              {data.location !== "visible" && (
                <p className="file-reference-note" role="status">
                  {t[data.location]}
                </p>
              )}
              {data.truncated && <p className="file-reference-note">{t.truncated}</p>}
              <FileTextPreview
                path={data.path}
                text={data.text}
                firstLine={data.first_line}
                selectedLine={data.location === "visible" ? data.requested.line : null}
              />
            </>
          )
        )}
      </div>
    </dialog>
  );
}
