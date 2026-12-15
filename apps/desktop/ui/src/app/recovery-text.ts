import { useEffect } from "react";

import { useApi } from "../api";
import { defineMessages, useMessages } from "../lib/i18n";

const messages = defineMessages(
  {
    title: "Catch 的页面接连意外停止",
    message: "重新加载页面重试。如果还是这样，请退出后重新打开 Catch。",
    reload: "重新加载",
    quit: "退出 Catch",
  },
  {
    title: "Catch's page stopped unexpectedly several times",
    message: "Reload the page to try again. If this keeps happening, quit and reopen Catch.",
    reload: "Reload",
    quit: "Quit Catch",
  },
);

/**
 * Hands the shell the words of the native dialog it shows when the page keeps ending. By then the
 * page cannot run, so it sends them in the UI's language as it starts and whenever that changes.
 */
export function useRecoveryText() {
  const api = useApi();
  const text = useMessages(messages);
  useEffect(() => {
    void api.setRecoveryText(text);
  }, [api, text]);
}
