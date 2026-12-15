import { useCallback, useId, useMemo, useRef, useState, type RefObject } from "react";

import type { Api, ChatFileScope, ChatSnapshot } from "../../../api";
import type { MarkdownFileReference } from "../../../shared/markdownFileReferences";
import { FileReferencePreview, type FileReferenceSelection } from "./FileReferencePreview";
import { conversationDetailReader } from "./conversationReadModel";

/** Detail and reference actions use the same selected conversation identity. */
export function useConversationFileReaders(
  api: Api,
  agent: string,
  sessionId: string,
  runtime: Pick<ChatSnapshot, "agent" | "runtime_id" | "cwd"> | undefined,
  branchId: string | undefined,
  historyCwd: string | null | undefined,
) {
  const runtimeId = runtime?.runtime_id ?? null;
  const referenceAgent = runtime?.agent ?? agent;
  const cwd = runtime?.cwd ?? historyCwd;
  const files = { agent, sessionId, runtimeId, branchId };
  const referenceScope = useMemo(
    () =>
      cwd && sessionId
        ? {
            agent: referenceAgent,
            session_id: sessionId,
            runtime_id: runtimeId,
            branch_id: branchId ?? null,
            cwd,
          }
        : undefined,
    [referenceAgent, sessionId, runtimeId, branchId, cwd],
  );
  return {
    files,
    referenceScope,
    detail: conversationDetailReader(api, {
      agent,
      sessionId,
      runtimeId: runtimeId ?? undefined,
      branchId,
    }),
  };
}

/** A scope change retires the inspector immediately, even if an older IPC read finishes later. */
export function useFileReferencePreview(
  scope: ChatFileScope | undefined,
  fallback: RefObject<HTMLDivElement | null>,
) {
  const serial = useRef(0);
  const owner = useId();
  const identity = JSON.stringify(scope);
  const [state, setState] = useState<{ identity: string | undefined; selection?: FileReferenceSelection }>({
    identity,
  });
  if (state.identity !== identity) setState({ identity });
  const selection = state.identity === identity ? state.selection : undefined;
  const open = useCallback(
    (entryId: string, reference: MarkdownFileReference, trigger: HTMLButtonElement) => {
      if (scope)
        setState({
          identity,
          selection: { activation: `${owner}/${++serial.current}`, scope, entryId, reference, trigger },
        });
    },
    [identity, owner, scope],
  );
  const active = selection && JSON.stringify(selection.scope) === identity ? selection : undefined;
  return {
    open: scope ? open : undefined,
    preview: active ? (
      <FileReferencePreview
        key={active.activation}
        selection={active}
        fallback={fallback}
        onClose={() =>
          setState((current) =>
            current.selection?.activation === active.activation ? { identity: current.identity } : current,
          )
        }
      />
    ) : null,
  };
}
