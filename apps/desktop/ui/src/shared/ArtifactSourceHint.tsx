import type { Artifact } from "../api";
import { defineMessages, useMessages } from "../lib/i18n";
import { Tooltip } from "./Tooltip";
import "./ArtifactSourceHint.css";

const messages = defineMessages(
  {
    label: "会话期间出现",
    detail: "按文件创建或修改时间收录，可能包含你在同一时段手动放入的文件。",
  },
  {
    label: "Appeared during session",
    detail:
      "Found by creation or modification time; this may include files you added manually during the session.",
  },
);

export function ArtifactSourceHint({ source }: { source: Artifact["source"] }) {
  const t = useMessages(messages);
  if (source !== "session_window") return null;
  return (
    <Tooltip content={t.detail}>
      {(description) => (
        <span className="artifact-source-hint" tabIndex={0} aria-describedby={description}>
          {t.label}
        </span>
      )}
    </Tooltip>
  );
}
