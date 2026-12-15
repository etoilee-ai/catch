import { describe, expect, it } from "vitest";
import type { ChatFileIssue } from "../src/api/chat-api";
import { errorDetail, errorMessage } from "../src/api/errors";

/** A file reference the shell could not preview, as `chatReferencePreview` rejects with it. */
const refused = (reason: ChatFileIssue) => ({ kind: "chat_reference", reason });

describe("conversation file-reference failures", () => {
  it("words ambiguity, search limit and exclusion reasons usefully", () => {
    for (const code of [
      "ambiguous",
      "search_limit",
      "excluded_conversation",
      "not_found_in_search",
      "missing_file",
    ] as const) {
      expect(errorMessage(refused({ code }), "zh")).not.toMatch(/\[object Object\]|undefined/u);
      expect(errorMessage(refused({ code }), "en")).not.toMatch(/\[object Object\]|undefined/u);
    }
    const readFailed = refused({ code: "read_failed", detail: "permission denied" });
    expect(errorMessage(readFailed, "zh")).toBe("读取文件失败。请检查文件权限后重试。");
    // The system's words stay behind 「详情」, out of the sentence.
    expect(errorDetail(readFailed)).toBe("permission denied");
  });

  it("keeps an unlocated search distinct from a confirmed missing file", () => {
    const failure = refused({ code: "not_found_in_search" });
    expect(errorMessage(failure, "zh")).toBe(
      "本次查找未定位到引用的文件。请核对会话目录内的完整路径后重试。",
    );
    expect(errorMessage(failure, "en")).toBe(
      "This search did not locate the referenced file. Check its full path within the conversation directory and try again.",
    );
    expect(errorMessage(refused({ code: "missing_file" }), "en")).toContain("no longer exists");
  });
});
