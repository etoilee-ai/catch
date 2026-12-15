import type { ChatDetail } from "../../../api";
import { useQuery } from "@tanstack/react-query";
import { compareFileDiff } from "./fileDiffModel";
import { useMemo, useState } from "react";
import { type ChatEntry, errorDetail, failureSentence } from "../../../api";
import { useLocale, useMessages } from "../../../lib/i18n";
import { chatKeys } from "../../../queries/chat";
import { Button } from "../../../shared/Button";
import type { FileScope } from "./FileActions";
import { messages } from "./messages";
import { FileDiff, type FileDiffBlock } from "./FileDiff";
import { ProblemText } from "../../../widgets/ProblemText";

type ToolVersion = Pick<ChatEntry, "id" | "detail_revision">;

async function readChanges(
  tools: ToolVersion[],
  load: (id: string, revision?: string) => Promise<ChatDetail>,
  signal: AbortSignal,
) {
  const files = new Map<string, FileDiffBlock[]>();
  let problem: { cause: unknown } | null = null;
  for (const { id, detail_revision } of tools) {
    signal.throwIfAborted();
    try {
      const { view } = await load(id, detail_revision);
      if (view.kind !== "blocks") continue;
      for (const diff of view.blocks) {
        if (diff.kind !== "file_diff") continue;
        if (diff.old_text === diff.new_text) continue;
        const edits = files.get(diff.path) ?? [];
        // Adapters can emit separate hunks containing only the modified parts of a file.
        edits.push(diff);
        files.set(diff.path, edits);
      }
    } catch (e) {
      problem ??= { cause: e };
    }
  }
  return {
    files: Array.from(files.values()),
    problem,
  };
}

export function TurnChanges({
  scope,
  tools,
  load,
}: {
  scope: FileScope;
  tools: ToolVersion[];
  load: (id: string, revision?: string) => Promise<ChatDetail>;
}) {
  const t = useMessages(messages);
  const locale = useLocale();
  const [open, setOpen] = useState(false);
  const { data, isPending, refetch } = useQuery({
    queryKey: chatKeys.turnChanges(scope, tools),
    queryFn: ({ signal }) => readChanges(tools, load, signal),
    enabled: open,
    // A detail version changes the query; pure status frames keep the opened review.
    staleTime: "static",
    gcTime: 0,
  });
  return (
    <details className="turn-changes" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>{data?.files.length ? t.changedFiles(data.files.length) : t.turnChanges}</summary>
      {open && isPending && <p role="status">{t.loading}</p>}
      {open && data && (
        <>
          {data.problem && (
            <ProblemText
              role="alert"
              detail={errorDetail(data.problem.cause)}
              action={
                <>
                  {" "}
                  {scope.runtimeId && tools.some(({ id }) => id.startsWith("source/")) && (
                    <>{t.frozenHistoryHint} </>
                  )}
                  <Button small onClick={() => void refetch()}>
                    {t.retry}
                  </Button>
                </>
              }
            >
              {failureSentence(t.partialChanges, data.problem.cause, locale)}
            </ProblemText>
          )}
          {data.files.length === 0 && !data.problem && <p>{t.noTurnChanges}</p>}
          {data.files.map((edits, index) => (
            <ChangedFile key={edits[0]!.path} edits={edits} initiallyOpen={index === 0} />
          ))}
        </>
      )}
    </details>
  );
}

function ChangedFile({ edits, initiallyOpen }: { edits: FileDiffBlock[]; initiallyOpen: boolean }) {
  const t = useMessages(messages);
  const [open, setOpen] = useState(initiallyOpen);
  const summary = useMemo(() => {
    if (edits.length !== 1) return undefined;
    return compareFileDiff(edits[0]!);
  }, [edits]);
  return (
    <details className="turn-file" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>
        <code>{edits[0]!.path}</code>
        {summary && (
          <span className="turn-file-count">
            <span data-edit="added">+{summary.added}</span>{" "}
            <span data-edit="removed">−{summary.removed}</span>
          </span>
        )}
      </summary>
      {open &&
        edits.map((edit, index) => (
          <div key={index}>
            {edits.length > 1 && <p>{t.changeNumber(index + 1)}</p>}
            <FileDiff edit={edit} prepared={summary} />
          </div>
        ))}
    </details>
  );
}
