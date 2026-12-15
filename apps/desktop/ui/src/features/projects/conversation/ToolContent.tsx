import type { ChatDetail } from "../../../api";
import { memo } from "react";
import { FileDiff } from "./FileDiff";

/** Render only the core's typed projection; raw diagnostic bytes remain separately available. */
export const ToolContent = memo(function ToolContent({ detail }: { detail: ChatDetail }) {
  const { view } = detail;
  if (view.kind !== "blocks") {
    const text = view.kind === "text" || view.kind === "raw" ? view.text : detail.raw;
    // An empty <pre> keeps its block margins and leaves a blank gap under the exit status.
    return text === "" ? null : <pre>{text}</pre>;
  }
  if (view.render_raw) return <pre>{detail.raw}</pre>;
  return (
    <>
      {view.blocks.map((block, index) => {
        switch (block.kind) {
          case "file_diff":
            return (
              <section key={index} className="chat-diff">
                <strong>{block.path}</strong>
                <FileDiff edit={block} />
              </section>
            );
          case "text":
            return <pre key={index}>{block.text}</pre>;
          case "unknown":
            return <pre key={index}>{block.json}</pre>;
        }
      })}
    </>
  );
});
