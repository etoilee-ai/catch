import { lazy, Suspense, useMemo } from "react";
import { compareFileDiff, type FileDiffBlock, type FileDiffComparison } from "./fileDiffModel";
import { useMessages } from "../../../lib/i18n";
import { messages } from "./messages";
import "./FileDiff.css";

const PierreDiff = lazy(() => import("./PierreDiff"));
export type { FileDiffBlock } from "./fileDiffModel";

export function FileDiff({ edit, prepared }: { edit: FileDiffBlock; prepared?: FileDiffComparison }) {
  const comparison = useMemo(
    () => (prepared === undefined ? compareFileDiff(edit) : prepared),
    [prepared, edit],
  );
  const t = useMessages(messages);
  if ((edit.old_text ?? "") === edit.new_text) return <p>{t.noTextChanges}</p>;
  return (
    <Suspense fallback={<p role="status">{t.loading}</p>}>
      <PierreDiff edit={edit} comparison={comparison} />
    </Suspense>
  );
}
