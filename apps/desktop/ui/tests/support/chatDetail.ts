// Builds a ChatDetail from a raw output string, as the shell's IPC projection would (catch-chat).
// A fixture builder over the product's own `resolveChatDetail`, not an API rule: the projection itself
// is tested in the Rust corpus and runs on the real engine in e2e-engine/content.
import { resolveChatDetail, type ChatDetailWire, type ChatDetailText } from "../../src/api/chat-detail";
import type { ChatDetail, ChatDetailBlock, ChatEntry } from "../../src/api/chat-api";

export function chatDetail(
  raw: string,
  entry: Partial<Pick<ChatEntry, "kind" | "detail_format" | "terminal">> = {},
): ChatDetail {
  return resolveChatDetail(detailWire(raw, entry));
}

function detailWire(
  raw: string,
  entry: Partial<Pick<ChatEntry, "kind" | "detail_format" | "terminal">>,
): ChatDetailWire {
  if (entry.kind === "image") return imageDetail(raw);
  const reference = prefix(raw, entry.terminal?.output_utf16);
  const output = reference.kind === "prefix" ? raw.slice(0, reference.utf16) : raw;
  if (entry.detail_format === "text")
    return {
      raw,
      view: { kind: "text", text: reference, terminal: entry.terminal ?? null },
      copy: reference,
    };
  const prefixCopy =
    output === raw
      ? null
      : {
          kind: "owned" as const,
          text: chatDetail(output, { detail_format: entry.detail_format }).copy,
        };
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    /* Literal fallback. */
  }
  if (!Array.isArray(value) || !value.length)
    return { raw, view: { kind: "raw" }, copy: prefixCopy ?? reference };
  const sources = elementSources(raw);
  const blocks = value.map((block, index): ChatDetailBlock => {
    if (typeof block === "object" && block !== null) {
      if (
        block.type === "diff" &&
        typeof block.path === "string" &&
        typeof block.newText === "string" &&
        (block.oldText == null || typeof block.oldText === "string")
      )
        return {
          kind: "file_diff",
          path: block.path,
          old_text: block.oldText ?? null,
          new_text: block.newText,
        };
      if (
        (block.type === "text" ||
          (entry.detail_format === "source_text_blocks" && block.type === "input_text")) &&
        typeof block.text === "string"
      )
        return { kind: "text", text: block.text };
      if (
        block.type === "content" &&
        block.content?.type === "text" &&
        typeof block.content.text === "string"
      )
        return { kind: "text", text: block.content.text };
    }
    return { kind: "unknown", json: sources[index] ?? JSON.stringify(block) };
  });
  return {
    raw,
    view: {
      kind: "blocks",
      blocks,
      render_raw: value.some((block) => typeof block !== "object" || block === null),
    },
    copy:
      prefixCopy ?? (blocks.every((block) => block.kind === "text") ? { kind: "text_blocks" } : reference),
  };
}

/** Keep delayed test reads and their interpretation in the same request snapshot. */
export function detailReader<Args extends unknown[]>(
  read: (...args: Args) => Promise<string>,
  entry: Partial<Pick<ChatEntry, "kind" | "detail_format" | "terminal">> = {},
): (...args: Args) => Promise<ChatDetail> {
  return async (...args) => chatDetail(await read(...args), entry);
}

function prefix(raw: string, limit?: number): ChatDetailText {
  if (limit == null || limit >= raw.length) return { kind: "raw" };
  let utf16 = 0;
  for (const character of raw) {
    if (utf16 + character.length > limit) break;
    utf16 += character.length;
  }
  return { kind: "prefix", utf16 };
}

/** Source text of each top-level element of a valid JSON array, as the core's raw block slices. */
function elementSources(raw: string): string[] {
  const sources: string[] = [];
  let depth = 0;
  let start = -1;
  let string = false;
  for (let index = 0; index < raw.length; index++) {
    const character = raw[index];
    if (string) {
      if (character === "\\") index++;
      else if (character === '"') string = false;
      continue;
    }
    if (character === '"') string = true;
    if (depth === 1 && start < 0 && !/[\s,\]]/.test(character!)) start = index;
    if (character === "[" || character === "{") depth++;
    else if (character === "]" || character === "}") depth--;
    if (depth === 1 && character === ",") {
      sources.push(raw.slice(start, index).trimEnd());
      start = -1;
    } else if (depth === 0 && character === "]" && start >= 0)
      sources.push(raw.slice(start, index).trimEnd());
  }
  return sources;
}

function imageDetail(raw: string): ChatDetailWire {
  if (raw.length > 64 * 1024 * 1024)
    return { raw, view: { kind: "invalid_image", reason: "too_large" }, copy: { kind: "raw" } };
  try {
    const image = JSON.parse(raw);
    if (
      image &&
      typeof image === "object" &&
      typeof image.mimeType === "string" &&
      /^image\/(?:png|jpeg|webp|gif)$/u.test(image.mimeType) &&
      typeof image.data === "string" &&
      /^[A-Za-z0-9+/]+={0,2}$/u.test(image.data)
    )
      return {
        raw,
        view: { kind: "image", mime_type: image.mimeType, data: { kind: "owned", text: image.data } },
        copy: { kind: "raw" },
      };
  } catch {
    // Damaged source data is represented by a typed error in the core.
  }
  return { raw, view: { kind: "invalid_image", reason: "invalid" }, copy: { kind: "raw" } };
}
