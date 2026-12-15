import { formatPatch, structuredPatch } from "diff";
import type { ChatDetailBlock } from "../../../api";

export type FileDiffBlock = Extract<ChatDetailBlock, { kind: "file_diff" }>;
export type FileDiffComparison = ReturnType<typeof compareFileDiff>;

const maxDiffLines = 2000;
const maxDiffCharacters = 256_000;

export function compareFileDiff(edit: FileDiffBlock) {
  const oldText = edit.old_text ?? "";
  const newText = edit.new_text;
  const oneSide = !oldText || !newText ? { added: lineCount(newText), removed: lineCount(oldText) } : null;
  if (
    oneSide &&
    (oneSide.added + oneSide.removed > maxDiffLines || oldText.length + newText.length > maxDiffCharacters)
  )
    return { ...oneSide, patch: null };
  const patch = structuredPatch(edit.path, edit.path, oldText, newText, undefined, undefined, {
    timeout: 40,
  });
  if (!patch) return oneSide ? { ...oneSide, patch: null } : null;
  let added = 0;
  let removed = 0;
  let lines = 0;
  let characters = 0;
  for (const hunk of patch.hunks) {
    lines += hunk.lines.length;
    for (const line of hunk.lines) {
      characters += line.length + 1;
      if (line.startsWith("+")) added++;
      else if (line.startsWith("-")) removed++;
    }
  }
  // Bound the rows that will actually be rendered, not unchanged file contents.
  // Keep counts even when the body must fall back to complete plain text.
  return {
    patch: lines <= maxDiffLines && characters <= maxDiffCharacters ? formatPatch(patch) : null,
    added,
    removed,
  };
}

function lineCount(text: string) {
  let lines = text && !text.endsWith("\n") ? 1 : 0;
  for (let index = text.indexOf("\n"); index !== -1; index = text.indexOf("\n", index + 1)) lines++;
  return lines;
}
