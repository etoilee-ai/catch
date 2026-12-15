import type { ChatDetail } from "../../../api";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

import { type ChatEntry, knownErrorMessage, errorDetail, useApi } from "../../../api";
import { useLocale, useMessages } from "../../../lib/i18n";
import { chatKeys } from "../../../queries/chat";
import { Button } from "../../../shared/Button";
import type { FileScope } from "./FileActions";
import { imageSource, MessageImageViewer } from "./MessageImageViewer";
import { messages } from "./messages";
import { refreshImageHistory } from "./refreshImageHistory";
import { recentImages } from "./recentImages";
import "./MessageImage.css";
import { ProblemText } from "../../../widgets/ProblemText";

// This is the history reader's limit for one original record and the live runtime's memory limit.
const MAX_DETAIL = 64 * 1024 * 1024;

export function MessageImage({
  entry,
  compact = false,
  loadDetail,
  files,
}: {
  entry: ChatEntry;
  compact?: boolean;
  loadDetail: (id: string) => Promise<ChatDetail>;
  files: FileScope;
}) {
  const t = useMessages(messages);
  const locale = useLocale();
  const client = useQueryClient();
  const api = useApi();
  const name = entry.title || t.image;
  const block = useRef<HTMLDivElement>(null);
  const thumbnail = useRef<HTMLButtonElement>(null);
  const viewer = useRef<HTMLDialogElement>(null);
  const [requested, setRequested] = useState(() => typeof IntersectionObserver === "undefined");
  const [brokenSource, setBrokenSource] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [viewing, setViewing] = useState(false);
  const unavailable = entry.unavailable_bytes > 0 || entry.detail_bytes === 0;
  const tooLarge = entry.status === "too_large" || entry.detail_bytes > MAX_DETAIL;
  const invalid = entry.status === "unsupported_image" || entry.status === "malformed_image";
  const available = !unavailable && !tooLarge && !invalid;

  // Transcript overscan can mount offscreen images. Request them when they enter the actual view.
  useEffect(() => {
    if (requested || !available || !block.current) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((item) => item.isIntersecting)) {
        setRequested(true);
        observer.disconnect();
      }
    });
    observer.observe(block.current);
    return () => observer.disconnect();
  }, [available, requested]);
  const queryKey = chatKeys.image(files, entry);
  // A source record shows as a thumbnail and its viewer reads the original; only history names
  // an exact record that can be remembered.
  const sourced = entry.id.startsWith("source/");
  const recentKey = files.runtimeId === null && sourced ? JSON.stringify(queryKey) : null;
  const thumbnailOf = (id: string) => api.chatHistoryImage(files.agent, files.sessionId, id, files.branchId);
  const query = useQuery({
    queryKey,
    queryFn: (context) =>
      recentImages(client).read(
        recentKey,
        async () => imageSource(await (sourced ? thumbnailOf(entry.id) : loadDetail(entry.id))),
        () => context.signal,
      ),
    enabled: requested && available,
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  });
  const image = query.data;
  const src = image && "src" in image ? image.src : null;
  const detailProblem = image && "problem" in image ? image.problem : null;
  const thumbnailFailed = sourced && available && detailProblem !== null;
  const openImage = (event: { currentTarget: HTMLButtonElement }) => {
    thumbnail.current = event.currentTarget;
    setViewing(true);
    viewer.current?.showModal();
  };
  const historical = files.runtimeId === null;
  const frozenHistory = !historical && entry.id.startsWith("source/");
  const retry = async () => {
    if (historical) {
      setRefreshing(true);
      try {
        if (!(await refreshImageHistory(client, files, entry))) return;
      } finally {
        setRefreshing(false);
      }
    }
    await query.refetch();
  };
  const known = thumbnailFailed
    ? t.thumbnailUnavailable
    : tooLarge || detailProblem === "too_large"
      ? t.imageTooLarge
      : invalid || detailProblem === "invalid" || (src !== null && src === brokenSource)
        ? t.imageInvalid
        : unavailable
          ? t.imageUnavailable
          : null;
  // A failed read says why only when Catch has words for it; the system's own text is behind 「详情」.
  const readFailed = known === null && query.isError;
  const problem = readFailed ? t.imageReadFailed(knownErrorMessage(query.error, locale)) : known;

  return (
    <div className="message-image" data-compact={compact || undefined} ref={block}>
      {problem !== null ? (
        <div className="message-image-fallback">
          <span>{name}</span>
          <ProblemText detail={readFailed ? errorDetail(query.error) : null}>{problem}</ProblemText>
          {thumbnailFailed && <Button onClick={openImage}>{t.openImage(name)}</Button>}
          {query.isError && frozenHistory && <p>{t.frozenHistoryHint}</p>}
          {query.isError && available && (
            <Button pending={refreshing || query.isFetching} onClick={() => void retry()}>
              {historical ? t.refreshHistory : t.retry}
            </Button>
          )}
        </div>
      ) : src !== null ? (
        <button
          type="button"
          className="message-image-thumbnail"
          ref={thumbnail}
          aria-label={t.openImage(name)}
          aria-haspopup="dialog"
          title={t.openImage(name)}
          onClick={openImage}
        >
          <img src={src} alt="" onError={() => setBrokenSource(src)} />
        </button>
      ) : requested ? (
        <p className="message-image-status" role="status">
          {t.imageLoading}
        </p>
      ) : (
        <Button onClick={() => setRequested(true)}>{t.loadImage(name)}</Button>
      )}
      {(src !== null || thumbnailFailed) && (
        <MessageImageViewer
          ref={viewer}
          name={name}
          src={src}
          original={{
            scope: files,
            entry,
            load: async () => imageSource(await loadDetail(entry.id)),
            required: sourced,
            refresh: historical ? () => refreshImageHistory(client, files, entry) : null,
          }}
          open={viewing}
          close={() => viewer.current?.close()}
          onClose={() => {
            setViewing(false);
            thumbnail.current?.focus({ preventScroll: true });
          }}
        />
      )}
    </div>
  );
}
