import { ComposerPrimitive, type ThreadComposerRuntime } from "@assistant-ui/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useId, useSyncExternalStore } from "react";
import { errorMessage, useApi, type ChatSnapshot, errorDetail } from "../../../api";
import { useLocale, useMessages } from "../../../lib/i18n";
import { Button } from "../../../shared/Button";
import { enqueueFollowup, sendSteer, updateFollowup, useFollowups, type DeliveryFailure } from "./followups";
import { messages } from "./messages";
import { ProblemText } from "../../../widgets/ProblemText";

function deliveryProblem(error: DeliveryFailure): unknown {
  if ("cause" in error) return error.cause;
  return error.kind === "rejected" ? error.failure : error;
}

export function FollowupList({
  agent,
  session,
  composer,
  canRestore,
}: {
  agent: string;
  session: string;
  composer: ThreadComposerRuntime;
  canRestore: boolean;
}) {
  const t = useMessages(messages);
  const locale = useLocale();
  const client = useQueryClient();
  const draft = useSyncExternalStore(composer.subscribe, () => composer.getState().text);
  const items = useFollowups().filter((item) => item.agent === agent && item.session === session);
  if (!items.length) return null;
  return (
    <ul className="chat-queue" aria-label={t.followupMessages}>
      {items.map((item) => (
        <li key={item.id} className="chat-queued">
          <small role="status">
            {item.error?.kind === "unconfirmed"
              ? t.followupUnconfirmed
              : item.state === "held"
                ? t.followupHeld
                : item.state === "sending"
                  ? t.followupSending
                  : t.followupQueued}
          </small>
          {item.error && (
            <ProblemText
              className="chat-error"
              role="alert"
              detail={errorDetail(deliveryProblem(item.error))}
            >
              {errorMessage(deliveryProblem(item.error), locale)}
            </ProblemText>
          )}
          {item.edit !== null && item.state !== "sending" ? (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                updateFollowup(client, item.id, (current) => ({
                  ...current,
                  text: current.edit!,
                  edit: null,
                }));
              }}
            >
              <textarea
                aria-label={t.editFollowup}
                value={item.edit}
                onChange={(event) => {
                  const edit = event.currentTarget.value;
                  updateFollowup(client, item.id, (current) => ({ ...current, edit }));
                }}
              />
              <div className="chat-queue-actions">
                <Button small variant="tonal" type="submit" disabled={!item.edit.trim()}>
                  {t.saveFollowup}
                </Button>
                <Button
                  small
                  variant="ghost"
                  onClick={() => updateFollowup(client, item.id, (current) => ({ ...current, edit: null }))}
                >
                  {t.cancel}
                </Button>
              </div>
            </form>
          ) : (
            <div className="chat-queue-line">
              <p>{item.text}</p>
              {item.state !== "sending" && (
                <div className="chat-queue-actions">
                  {item.state === "held" ? (
                    <Button
                      small
                      disabled={!canRestore || draft !== ""}
                      onClick={() => {
                        composer.setText(item.text);
                        updateFollowup(client, item.id, () => null);
                      }}
                    >
                      {t.restore}
                    </Button>
                  ) : (
                    <Button
                      small
                      onClick={() =>
                        updateFollowup(client, item.id, (current) => ({ ...current, edit: current.text }))
                      }
                    >
                      {t.editFollowup}
                    </Button>
                  )}
                  <Button small variant="ghost" onClick={() => updateFollowup(client, item.id, () => null)}>
                    {t.removeFollowup}
                  </Button>
                </div>
              )}
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}

export function ChatComposer({
  view,
  composer,
  focusOnReady,
  onFocused,
  onStop,
}: {
  view: ChatSnapshot;
  composer: ThreadComposerRuntime;
  focusOnReady: boolean;
  onFocused: () => void;
  /** Settles once the stop request is answered; the snapshot then says whether the turn ended. */
  onStop: () => Promise<void>;
}) {
  const t = useMessages(messages);
  const api = useApi();
  const client = useQueryClient();
  const hintId = useId();
  const draft = useSyncExternalStore(composer.subscribe, () => composer.getState().text);
  const steering = useFollowups().some(
    (item) => item.runtime === view.runtime_id && item.delivery === "steer" && item.state === "sending",
  );
  const running = view.phase === "running" || view.phase === "cancelling";
  const stop = useMutation({ mutationFn: onStop });
  const canSend = view.phase === "running" && view.session_id !== null && !!draft.trim();
  const hint =
    view.phase === "running" && view.can_steer
      ? t.steerHint
      : running
        ? t.draftHint
        : view.phase === "ready"
          ? t.hint
          : null;
  return (
    <ComposerPrimitive.Root className="chat-composer">
      <ComposerPrimitive.Input
        autoFocus={focusOnReady && view.phase === "ready"}
        onFocus={focusOnReady ? onFocused : undefined}
        aria-label={t.input}
        aria-describedby={hint ? hintId : undefined}
        placeholder={t.input}
        submitMode={view.phase === "ready" ? "enter" : "none"}
        addAttachmentOnPaste={false}
        onKeyDownCapture={(event) => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) event.stopPropagation();
        }}
      />
      <div className="chat-actions">
        <small id={hintId}>{hint}</small>
        {running ? (
          <>
            <Button
              variant="ghost"
              pending={stop.isPending || view.phase === "cancelling"}
              onClick={() => stop.mutate()}
            >
              {t.stop}
            </Button>
            {view.can_steer && (
              <Button
                disabled={!canSend || steering}
                onClick={() => {
                  if (sendSteer(client, api, view, composer.getState().text)) composer.setText("");
                }}
              >
                {t.steerFollowup}
              </Button>
            )}
            <Button
              disabled={!canSend}
              onClick={() => {
                if (enqueueFollowup(client, view, composer.getState().text)) composer.setText("");
              }}
            >
              {t.queueFollowup}
            </Button>
          </>
        ) : (
          <ComposerPrimitive.Send asChild>
            <Button variant="primary">{t.send}</Button>
          </ComposerPrimitive.Send>
        )}
      </div>
    </ComposerPrimitive.Root>
  );
}
