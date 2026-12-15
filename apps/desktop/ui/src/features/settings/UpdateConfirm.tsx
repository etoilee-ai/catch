import { useEffect, useId, useRef } from "react";

import { defineMessages, useMessages } from "../../lib/i18n";
import { Button } from "../../shared/Button";
import type { useAppUpdates } from "./useAppUpdates";
import "./UpdateConfirm.css";

const messages = defineMessages(
  {
    title: "停止对话并更新？",
    body: (count: number) => `有 ${count} 个对话还在进行，更新将停止它们并重启 Catch。`,
    later: "稍后",
    update: "停止并更新",
  },
  {
    title: "Stop conversations and update?",
    body: (count) =>
      `${count} conversation${count === 1 ? " is" : "s are"} still in progress. Updating stops them and restarts Catch.`,
    later: "Later",
    update: "Stop and update",
  },
);

/** Only the core's interruption count opens this question; dismissing leaves all work running. */
export function UpdateConfirm({ state, confirmInstall, cancelInstall }: ReturnType<typeof useAppUpdates>) {
  const t = useMessages(messages);
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const pending = state.kind === "installing";
  const conversations =
    state.kind === "confirming" || state.kind === "installing" ? state.conversations : undefined;
  const showing = conversations !== undefined;
  useEffect(() => {
    const element = dialog.current;
    if (element === null) return;
    if (showing && !element.open) element.showModal();
    if (!showing && element.open) element.close();
  }, [showing]);
  return (
    <dialog
      ref={dialog}
      className="update-confirm"
      role="alertdialog"
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-body`}
      onCancel={(event) => {
        event.preventDefault();
        cancelInstall();
      }}
    >
      {conversations !== undefined && (
        <>
          <h2 id={`${id}-title`}>{t.title}</h2>
          <p id={`${id}-body`}>{t.body(conversations)}</p>
          <div className="update-confirm-actions">
            <Button variant="ghost" onClick={cancelInstall} disabled={pending} autoFocus>
              {t.later}
            </Button>
            <Button variant="tonal" onClick={confirmInstall} pending={pending}>
              {t.update}
            </Button>
          </div>
        </>
      )}
    </dialog>
  );
}
