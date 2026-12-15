import type { ChatDetail_Serialize, ChatDetailText, ChatDetailView_Serialize } from "@catch/bindings";

export type ChatDetailWire = ChatDetail_Serialize;
export type { ChatDetailText };
type TextView = Extract<ChatDetailView_Serialize, { kind: "text" }>;
type ImageView = Extract<ChatDetailView_Serialize, { kind: "image" }>;
export type ChatDetail = {
  raw: string;
  view:
    | (Omit<TextView, "text"> & { text: string })
    | Extract<ChatDetailView_Serialize, { kind: "blocks" | "invalid_image" }>
    | (Omit<ImageView, "data"> & { data: string })
    | { kind: "raw"; text: string };
  copy: string;
};

/** Resolve core-selected wire references without interpreting tool content or terminal facts. */
export function resolveChatDetail(detail: ChatDetailWire): ChatDetail {
  const text = (value: ChatDetailText): string => {
    switch (value.kind) {
      case "raw":
        return detail.raw;
      case "prefix":
        return detail.raw.slice(0, value.utf16);
      case "slice":
        return detail.raw.slice(value.start_utf16, value.end_utf16);
      case "owned":
        return value.text;
      case "text_blocks":
        if (detail.view.kind !== "blocks") throw new Error("Text-block copy needs a blocks view.");
        return detail.view.blocks
          .map((block) => {
            if (block.kind !== "text") throw new Error("Text-block copy needs only text blocks.");
            return block.text;
          })
          .join("\n\n");
    }
  };
  const view = detail.view;
  return {
    raw: detail.raw,
    view:
      view.kind === "text"
        ? { ...view, text: text(view.text) }
        : view.kind === "image"
          ? { ...view, data: text(view.data) }
          : view.kind === "raw"
            ? { kind: "raw", text: detail.raw }
            : view,
    copy: text(detail.copy),
  };
}
