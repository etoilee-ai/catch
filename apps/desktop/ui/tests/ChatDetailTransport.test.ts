import imageDetails from "../../../../fixtures/conversation-content/image-details.json";
import { expect, it, vi } from "vitest";
import { resolveChatDetail, type ChatDetailWire } from "../src/api/chat-detail";
import { chatDetail } from "./support/chatDetail";
import { chatApi } from "../src/api/chat-tauri";

const reads = vi.hoisted(() => ({
  chatDetail: vi.fn<(...args: (string | null)[]) => Promise<ChatDetailWire>>(),
  chatHistoryDetail: vi.fn<(...args: (string | null)[]) => Promise<ChatDetailWire>>(),
}));
vi.mock("@catch/bindings", () => ({ commands: reads, events: {} }));
vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({
  writeText: vi.fn<(text: string) => Promise<void>>(),
}));

it("rehydrates both native detail routes before returning to components", async () => {
  const raw = '[{"type":"text","text":"literal stdout"}]';
  const wire: ChatDetailWire = {
    raw,
    view: { kind: "text", text: { kind: "raw" }, terminal: null },
    copy: { kind: "raw" },
  };
  reads.chatDetail.mockResolvedValue(wire);
  reads.chatHistoryDetail.mockResolvedValue(wire);
  const expected = { raw, view: { kind: "text", text: raw, terminal: null }, copy: raw };
  expect(await chatApi.chatDetail("runtime", "entry", "revision")).toEqual(expected);
  expect(await chatApi.chatHistoryDetail("agent", "session", "entry")).toEqual(expected);
  expect(reads.chatDetail).toHaveBeenCalledWith("runtime", "entry", "revision");
  expect(reads.chatHistoryDetail).toHaveBeenCalledWith("agent", "session", "entry", null);
});

it("resolves the core-selected UTF-16 boundary and owned copy without inferring semantics", () => {
  const detail = resolveChatDetail({
    raw: "A🌿B\n\nfooter",
    view: { kind: "text", text: { kind: "prefix", utf16: 4 }, terminal: { output_utf16: 99 } },
    copy: { kind: "owned", text: "core-selected copy" },
  });
  expect(detail.view).toEqual({ kind: "text", text: "A🌿B", terminal: { output_utf16: 99 } });
  expect(detail.copy).toBe("core-selected copy");
  expect(resolveChatDetail({ raw: "image", view: { kind: "raw" }, copy: { kind: "raw" } })).toEqual({
    raw: "image",
    view: { kind: "raw", text: "image" },
    copy: "image",
  });
});

it("joins the view's text blocks for a text-block copy reference", () => {
  const view = {
    kind: "blocks" as const,
    blocks: [
      { kind: "text" as const, text: " a\r\n" },
      { kind: "text" as const, text: "b" },
    ],
    render_raw: false,
  };
  const detail = resolveChatDetail({ raw: "[]", view, copy: { kind: "text_blocks" } });
  expect(detail.copy).toBe(" a\r\n\n\nb");
  expect(() => resolveChatDetail({ raw: "x", view: { kind: "raw" }, copy: { kind: "text_blocks" } })).toThrow(
    "Text-block copy needs a blocks view.",
  );
});

const blocks = '[{"type":"text","text":"body"}]';
it.each([
  ["abc", 1, "a"],
  [blocks + "footer", blocks.length, "body"],
  [blocks, 1, "["],
  ["A🌿tail", 2, "A"],
  ["abc", 0, ""],
] as const)(
  "keeps the test detail builder's non-text prefix copy aligned for %s",
  (raw, output_utf16, expected) => {
    const detail = chatDetail(raw, { terminal: { output_utf16 } });
    expect(detail.raw).toBe(raw);
    expect(detail.copy).toBe(expected);
  },
);

it.each(["slice", "owned"] as const)("resolves %s image data on both native routes", async (kind) => {
  const raw = '{"label":"🌿中","mimeType":"image/png","data":"YWJj"}';
  const start = raw.indexOf("YWJj");
  const wire: ChatDetailWire = {
    raw,
    view: {
      kind: "image",
      mime_type: "image/png",
      data: kind === "slice" ? { kind, start_utf16: start, end_utf16: start + 4 } : { kind, text: "YWJj" },
    },
    copy: { kind: "raw" },
  };
  reads.chatDetail.mockResolvedValue(wire);
  reads.chatHistoryDetail.mockResolvedValue(wire);
  const expected = { raw, view: { kind: "image", mime_type: "image/png", data: "YWJj" }, copy: raw };
  expect(await chatApi.chatDetail("runtime", "image")).toEqual(expected);
  expect(await chatApi.chatHistoryDetail("agent", "session", "image")).toEqual(expected);
  expect(chatDetail(raw, { kind: "image" })).toEqual(expected);
});

it.each(imageDetails as ChatDetailWire[])("resolves the Rust image contract: $raw", (wire) => {
  const detail = resolveChatDetail(wire);
  expect(detail.copy).toBe(wire.raw);
  expect(chatDetail(wire.raw, { kind: "image" })).toEqual(detail);
  expect(detail.view).toMatchObject(wire.view.kind === "image" ? { kind: "image", data: "YWJj" } : wire.view);
});
