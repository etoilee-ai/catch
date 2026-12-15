import { useRef, useState } from "react";
import { useApi } from "../../../api";
import { useMessages } from "../../../lib/i18n";
import { ActionFailure } from "./ActionFailure";
import { usePendingAction } from "../../../shared/pending";
import { MoreMenu } from "../../../shared/MoreMenu";
import { messages } from "./messages";

export interface FileScope {
  agent: string;
  sessionId: string;
  runtimeId: string | null;
  branchId?: string;
}
export function FileActions({ path, scope }: { path: string; scope: FileScope }) {
  const api = useApi();
  const t = useMessages(messages);
  const [history, setHistory] = useState<string | null>(null);
  const [failure, setFailure] = useState<{ error: unknown } | null>(null);
  const reveal = useRef(false);
  const wait = usePendingAction(async () => {
    setFailure(null);
    try {
      if (reveal.current) await api.chatRevealFile(scope.agent, scope.sessionId, scope.runtimeId, path);
      else setHistory(await api.chatFileHistory(scope.agent, scope.sessionId, scope.runtimeId, path));
    } catch (e) {
      setFailure({ error: e });
    }
  });
  const act = (show: boolean) => {
    if (wait.pending) return;
    reveal.current = show;
    wait.start();
  };
  if (scope.branchId) return <p>{path}</p>;
  return (
    <div className="message-file-actions">
      <div className="message-file-heading">
        <p>{path}</p>
        <MoreMenu
          toolbar
          pending={wait.pending}
          label={t.fileActions(path)}
          items={[
            { label: t.reveal, onSelect: () => act(true) },
            {
              label: t.gitHistory,
              onSelect: () => act(false),
            },
          ]}
        />
      </div>
      {history !== null && <pre>{history || t.noGitHistory}</pre>}
      <ActionFailure failure={failure} />
    </div>
  );
}
