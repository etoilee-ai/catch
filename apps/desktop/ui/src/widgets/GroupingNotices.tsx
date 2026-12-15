import { pendingProjectId } from "../api";
import { defineMessages, useMessages } from "../lib/i18n";
import { FolderNotice, useFolderAccess } from "./FolderAccess";
import "./GroupingNotices.css";

const messages = defineMessages(
  {
    title: "待确认归属",
    body: "这些对话的项目身份尚未确认，暂不计入项目数。对话仍可浏览；恢复访问后会自动重新归组，也可以在设置中手动归到已有项目。",
  },
  {
    title: "Pending project grouping",
    body: "These conversations do not count as projects until their project identity is confirmed. You can still read them. Grouping retries once access is restored; you can also assign them to an existing project in settings.",
  },
);

/** A pending group has no confirmed directory, project purpose or project context to edit. */
export function PendingGroupBand() {
  const t = useMessages(messages);
  return (
    <header className="grouping-band">
      <h1 id="project-title">{t.title}</h1>
      <p>{t.body}</p>
    </header>
  );
}

/** Indirect Git dependencies need the same deliberate permission entry as protected projects. */
export function GroupingNotices() {
  const { all } = useFolderAccess();
  const needed = all.filter(
    (access) => access.state !== "allowed" && access.project_ids.includes(pendingProjectId),
  );
  if (needed.length === 0) return null;
  return (
    <div className="grouping-notices">
      {needed.map((access) => (
        <FolderNotice key={access.folder} access={access} grouping />
      ))}
    </div>
  );
}
