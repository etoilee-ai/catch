import { useMutation } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";

import { errorDetail, failureSentence, useApi, type QuitStatus } from "../api";
import { defineMessages, useLocale, useMessages } from "../lib/i18n";
import { Button } from "../shared/Button";
import "./QuitConfirm.css";
import { ProblemText } from "../widgets/ProblemText";

const messages = defineMessages(
  {
    askTitle: "关闭 Catch？",
    ask: (count: number) => `有 ${count} 个对话还在进行，关闭 Catch 会中断它们。`,
    askEnded: "对话都已结束，可以关闭 Catch。",
    cancel: "取消",
    quit: "继续关闭",
    stoppingTitle: "正在关闭 Catch",
    stopping: "正在停止对话和同步…",
    failedTitle: "还无法确认后台工作已结束",
    failed: "可以重试，或仍然退出。",
    quitAnyway: "仍然退出",
    retry: "重试",
    cannotCancel: "没能取消关闭",
    cannotQuit: "没能退出",
  },
  {
    askTitle: "Close Catch?",
    ask: (count) =>
      count === 1
        ? "1 conversation is still in progress. Closing Catch interrupts it."
        : `${count} conversations are still in progress. Closing Catch interrupts them.`,
    askEnded: "All conversations have ended. You can close Catch.",
    cancel: "Cancel",
    quit: "Close anyway",
    stoppingTitle: "Closing Catch",
    stopping: "Stopping conversations and sync…",
    failedTitle: "Could not confirm that background work ended",
    failed: "Retry, or quit anyway.",
    quitAnyway: "Quit anyway",
    retry: "Retry",
    cannotCancel: "Couldn't cancel closing",
    cannotQuit: "Couldn't quit",
  },
);

/**
 * Asks before quitting interrupts conversations that run or wait for the user, and says
 * when stopping them failed. The shell asks for it when the user closes the window or quits.
 */
export function QuitConfirm() {
  const api = useApi();
  const t = useMessages(messages);
  const locale = useLocale();
  const ids = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [status, setStatus] = useState<QuitStatus>({ kind: "open" });
  const refresh = () => void api.quitStatus().then(setStatus);
  const quit = useMutation({ mutationFn: () => api.confirmQuit(), onSettled: refresh });
  // Each choice shows it runs until the shell answers, and says so when it could not.
  const choose = useMutation({
    mutationFn: (choice: "stay" | "leave") => (choice === "stay" ? api.cancelQuit() : api.quitAnyway()),
    onSuccess: (_, choice) => choice === "stay" && refresh(),
  });
  const failure = choose.isError && (
    <ProblemText className="quit-confirm-error" role="alert" detail={errorDetail(choose.error)}>
      {failureSentence(choose.variables === "stay" ? t.cannotCancel : t.cannotQuit, choose.error, locale)}
    </ProblemText>
  );
  const retry = () => {
    choose.reset();
    quit.mutate();
  };

  const asking = status.kind === "asking";
  useEffect(() => {
    let active = true;
    const read = () => void api.quitStatus().then((next) => active && setStatus(next));
    // A page loaded while a quit is pending shows it: the shell reloads a page whose content
    // process ended, and the request it answered came before.
    read();
    // While the question shows, conversations that end change how many quitting interrupts.
    const subscriptions = [api.onQuitRequested(read), ...(asking ? [api.onChatChanged(read)] : [])];
    return () => {
      active = false;
      for (const subscription of subscriptions) void subscription.then((unsubscribe) => unsubscribe());
    };
  }, [api, asking]);

  const showing = status.kind !== "open";
  useEffect(() => {
    const element = dialog.current;
    if (element === null) return;
    if (showing && !element.open) element.showModal();
    if (!showing && element.open) element.close();
  }, [showing]);

  const stopping = status.kind === "stopping" || quit.isPending;
  const cancel = () => choose.mutate("stay");

  return (
    <dialog
      className="quit-confirm"
      ref={dialog}
      role="alertdialog"
      aria-labelledby={`${ids}-title`}
      aria-describedby={`${ids}-body`}
      onCancel={(event) => {
        // Escape means 取消 only while there is a choice to stay.
        event.preventDefault();
        if (asking && !stopping && !choose.isPending) cancel();
      }}
    >
      {stopping ? (
        <>
          <h2 id={`${ids}-title`}>{t.stoppingTitle}</h2>
          <p id={`${ids}-body`} role="status">
            {t.stopping}
          </p>
        </>
      ) : status.kind === "failed" ? (
        <>
          <h2 id={`${ids}-title`}>{t.failedTitle}</h2>
          <ProblemText detail={status.reason === "unconfirmed" ? "BACKEND_EXIT_UNCONFIRMED" : t.stopping}>
            {/* The dialog's description is the sentence alone, without the 「详情」 control. */}
            <span id={`${ids}-body`}>{t.failed}</span>
          </ProblemText>
          {failure}
          <div className="quit-confirm-actions">
            <Button
              variant="ghost"
              pending={choose.isPending && choose.variables === "leave"}
              onClick={() => choose.mutate("leave")}
            >
              {t.quitAnyway}
            </Button>
            <Button variant="tonal" disabled={choose.isPending} onClick={retry}>
              {t.retry}
            </Button>
          </div>
        </>
      ) : asking ? (
        <>
          <h2 id={`${ids}-title`}>{t.askTitle}</h2>
          <p id={`${ids}-body`}>{status.conversations > 0 ? t.ask(status.conversations) : t.askEnded}</p>
          {failure}
          <div className="quit-confirm-actions">
            <Button
              variant="ghost"
              pending={choose.isPending && choose.variables === "stay"}
              onClick={cancel}
            >
              {t.cancel}
            </Button>
            <Button variant="tonal" disabled={choose.isPending} onClick={retry}>
              {t.quit}
            </Button>
          </div>
        </>
      ) : null}
    </dialog>
  );
}
