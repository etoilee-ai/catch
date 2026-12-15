import type { FileDiffBlock } from "../../src/features/projects/conversation/FileDiff";

// Detail-routing tests inspect the renderer input; real shadow DOM is covered by file-diff.spec.ts.
export default function PlainDiff({ edit }: { edit: FileDiffBlock }) {
  return (
    <>
      <pre>{edit.old_text ?? ""}</pre>
      <pre>{edit.new_text}</pre>
    </>
  );
}
