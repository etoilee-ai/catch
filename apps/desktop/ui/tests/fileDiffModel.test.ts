// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { structuredPatch } from "diff";
import { compareFileDiff, type FileDiffBlock } from "../src/features/projects/conversation/fileDiffModel";

vi.mock("diff", async (importOriginal) => {
  const actual = await importOriginal<typeof import("diff")>();
  return { ...actual, structuredPatch: vi.fn<typeof actual.structuredPatch>(actual.structuredPatch) };
});
const compare = vi.mocked(structuredPatch);
const edit = (old_text: string | null, new_text: string): FileDiffBlock => ({
  kind: "file_diff",
  path: "example.txt",
  old_text,
  new_text,
});
beforeEach(() => {
  compare.mockClear();
});

describe("bounded file comparison", () => {
  it("derives summary counts and the rendered patch from one comparison", () => {
    const result = compareFileDiff(edit("old\ncontext\n", "new\ncontext\nextra"));
    expect(compare).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ added: 2, removed: 1 });
    expect(result?.patch).toContain("-old\n+new");
    expect(result?.patch).toContain("\\ No newline at end of file");
  });

  it("keeps zero counts for an empty newly recorded file", () => {
    expect(compareFileDiff(edit(null, ""))).toMatchObject({ added: 0, removed: 0 });
  });

  it.each([
    [null, "x\n".repeat(50000)],
    ["x".repeat(256001), ""],
  ] as const)("counts large one-sided changes without rich rendering or comparison", (oldText, newText) => {
    const result = compareFileDiff(edit(oldText, newText));
    expect(result?.patch).toBeNull();
    expect(result).toMatchObject(oldText ? { added: 0, removed: 1 } : { added: 50000, removed: 0 });
    expect(compare).not.toHaveBeenCalled();
  });

  it("keeps compact changes in files larger than the rendering limits", () => {
    const lines = Array.from({ length: 1100 }, (_, n) => `${n}: ${"context ".repeat(20)}\n`);
    const oldText = lines.join("");
    lines[550] = "updated\n";
    const result = compareFileDiff(edit(oldText, lines.join("")));
    expect(result).toMatchObject({ added: 1, removed: 1 });
    expect(result?.patch).toContain("+updated");
    expect(result?.patch?.length).toBeLessThan(2000);
  });

  it("preserves the plain-text fallback when the comparison times out", () => {
    const clock = vi.spyOn(Date, "now").mockReturnValueOnce(0).mockReturnValue(1000);
    try {
      expect(compareFileDiff(edit("old", "new"))).toBeNull();
      expect(compare).toHaveBeenCalledTimes(1);
    } finally {
      clock.mockRestore();
    }
  });
});
