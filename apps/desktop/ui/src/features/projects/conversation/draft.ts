import type { ThreadComposerRuntime } from "@assistant-ui/react";
import { useLayoutEffect } from "react";
import type { Api } from "../../../api";

const draftsByApi = new WeakMap<Api, Map<string, string>>();

/** Keep each conversation's draft in memory when navigation unmounts its composer. */
export function useConversationDraft(
  api: Api,
  agent: string,
  sessionId: string,
  composer: ThreadComposerRuntime,
) {
  useLayoutEffect(() => {
    if (!sessionId) return;
    let drafts = draftsByApi.get(api);
    if (!drafts) {
      drafts = new Map();
      draftsByApi.set(api, drafts);
    }
    const key = JSON.stringify([agent, sessionId]);
    composer.setText(drafts.get(key) ?? "");
    return composer.subscribe(() => {
      const { text } = composer.getState();
      if (text) drafts.set(key, text);
      else drafts.delete(key);
    });
  }, [api, agent, sessionId, composer]);
}
