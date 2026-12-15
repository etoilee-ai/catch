import type { ChatEntry } from "../../../api";
import { messages } from "./messages";
import { fileName } from "../../../shared/files";
import { writeNotice } from "./transcriptRows";

type Labels = (typeof messages)["zh"];

export function toolAction(entry: ChatEntry, t: Labels): string {
  switch (entry.tool?.kind) {
    case "read":
      return t.readTool;
    case "edit":
      return t.editTool;
    case "delete":
      return t.deleteTool;
    case "move":
      return t.moveTool;
    case "search":
      return t.searchTool;
    case "execute":
      return t.executeTool;
    case "think":
      return t.thinkTool;
    case "fetch":
      return t.fetchTool;
    case "switch_mode":
      return t.modeTool;
    default:
      return t.tool;
  }
}

const COMMAND_LABEL = 80;

/**
 * A script names itself by the start of its first line; the rest stays in the original invocation.
 * Scripts can be megabytes on one line, so only a bounded window of that line is examined.
 */
function commandHead(command: string | null | undefined): string {
  if (!command) return "";
  for (let start = 0; start < command.length;) {
    const end = command.indexOf("\n", start);
    const stop = end === -1 ? command.length : end;
    while (start < stop && /\s/.test(command[start]!)) start++;
    const window = Math.min(stop, start + COMMAND_LABEL * 4);
    const head = command.slice(start, window).trim();
    if (head) {
      const characters = [...head];
      return characters.length > COMMAND_LABEL || window < stop
        ? `${characters.slice(0, COMMAND_LABEL).join("").trimEnd()}…`
        : head;
    }
    start = stop + 1;
  }
  return "";
}

/** A written file is named like an edit: by its file name, with the full path in the body. */
export function writeLabel(entry: ChatEntry, t: Labels): string {
  const path = entry.paths[0]!;
  return `${t.wroteFile} · ${fileName(path) || path}`;
}

/** Provider titles may contain complete scripts. Only typed facts enter the compact heading. */
export function toolLabel(entry: ChatEntry, t: Labels): string {
  const action = toolAction(entry, t);
  const kind = entry.tool?.kind;
  if (kind && ["read", "edit", "delete", "move"].includes(kind)) {
    const target = entry.tool?.target ?? entry.paths[0];
    if (target) return `${action} · ${target.split(/[\\/]/).at(-1) || target}`;
  }
  if ((!kind || kind === "other") && entry.tool?.name) return `${action} · ${entry.tool.name}`;
  const command = kind === "execute" ? commandHead(entry.tool?.command) : "";
  if (command) return `${action} · ${command}`;
  return action;
}

export function workSummary(entries: ChatEntry[], t: Labels): string {
  const notices = entries.filter(writeNotice);
  const writes = new Set(notices.flatMap((entry) => entry.paths)).size;
  // Without tools, the progress the log folded is still counted beside its writes.
  const progress = entries.length - notices.length;
  const done = toolSummary(entries, t) ?? (progress || !writes ? t.progressGroup(progress) : undefined);
  return [done, writes ? t.wroteFiles(writes) : undefined].filter(Boolean).join(" · ");
}

function toolSummary(entries: ChatEntry[], t: Labels): string | undefined {
  const tools = entries.filter((entry) => entry.kind === "tool");
  if (!tools.length) return undefined;
  const files = new Set(tools.flatMap((entry) => entry.paths)).size;
  if (!tools.some((entry) => entry.tool?.kind && entry.tool.kind !== "other"))
    return t.toolGroup(tools.length, files);
  const actions = new Map<string, number>();
  for (const tool of tools) {
    const action = toolAction(tool, t);
    actions.set(action, (actions.get(action) ?? 0) + 1);
  }
  const visible = [...actions.entries()].slice(0, 2);
  const remaining = tools.length - visible.reduce((sum, [, count]) => sum + count, 0);
  return [
    ...visible.map(([action, count]) => t.toolActionCount(action, count)),
    ...(remaining ? [t.otherActions(remaining)] : []),
  ].join(" · ");
}
