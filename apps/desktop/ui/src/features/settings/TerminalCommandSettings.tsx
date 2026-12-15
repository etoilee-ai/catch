import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId } from "react";

import { useApi, type TerminalCommandState } from "../../api";
import { defineMessages, useMessages, type Locale } from "../../lib/i18n";
import { isWindows } from "../../lib/platform";
import { sourceKeys, terminalCommandQuery } from "../../queries/sources";
import { Button } from "../../shared/Button";
import { usePendingAction } from "../../shared/pending";
import { SkeletonRows } from "../../shared/states";
import { useShortPath } from "../../widgets/paths";
import { ProblemText } from "../../widgets/ProblemText";
import { useReadView } from "../../widgets/ReadView";
import { SettingsProblem } from "./SettingsProblem";

// Keep PATH management out of settings pending further validation (issue 427).
export const showTerminalCommand = false;

const messages = defineMessages(
  {
    terminalCommand: "终端命令",
    description: "在终端中搜索历史对话、追溯文件修改，提取可供其他 Agent 使用的上下文。",
    reading: "正在读取终端命令的状态",
    cannotRead: "读不到终端命令的状态",
    cannotRefresh: "终端命令的状态没能刷新，下面是上次读到的",
    retry: "重试",
    retryFor: (command: string) => `重新读取 ${command} 的状态`,
    notAdded: "未加入",
    added: "已加入",
    needsRepair: "需要修复",
    add: "加入 PATH",
    addFor: (command: string) => `把 ${command} 加入 PATH`,
    remove: "移除",
    removeFor: (command: string) => `从 PATH 移除 ${command}`,
    repair: "修复",
    repairFor: (command: string) => `修复 PATH 里的 ${command}`,
    revealFinder: "在 Finder 中显示",
    revealExplorer: "在资源管理器中显示",
    revealFor: (reveal: string, command: string) => `${reveal}：已有的 ${command}`,
    adminToAdd: "加入时 macOS 会要你输入管理员密码",
    theirsLink: "这个链接是你自己建的，Catch 不会移除它",
    theirsEntry: "这个 Path 条目是你自己加的，Catch 不会移除它",
    taken: (command: string) => `这里已有一个 ${command}，不是 Catch 的，Catch 不会替换它；移走后可以加入`,
    movedLink: "Catch 换了位置，这个链接还指向原来的地方",
    movedLinkAdmin: "Catch 换了位置，这个链接还指向原来的地方；修复时 macOS 会要你输入管理员密码",
    movedEntry: "Catch 换了位置，Path 里的这个条目还指向原来的文件夹",
    unreadable: (path: string) => `读不到 ${path}，Catch 不会改动它；检查它的权限后重试`,
    consequenceLink: (command: string, folder: string) =>
      `加入后，任何终端里都能直接运行 ${command}。删除 Catch 前先在这里移除 Catch 加的链接，否则它会留在 ${folder}。`,
    consequenceEntry: (command: string) =>
      `加入后，新打开的终端和 Agent 都能直接运行 ${command}，已经打开的要重新打开。卸载 Catch 时会移除 Catch 加的条目。`,
    cannotAdd: "没能加入 PATH",
    cannotRemove: "没能从 PATH 移除",
    cannotRepair: "没能修复 PATH 里的命令",
    cannotReveal: "没能显示它所在的位置",
  },
  {
    terminalCommand: "Terminal command",
    description:
      "Search conversations, trace file changes, and extract context for another agent from your terminal.",
    reading: "Reading the terminal command’s status",
    cannotRead: "Can’t read the terminal command’s status",
    cannotRefresh: "Couldn’t refresh the terminal command’s status; showing what was last read",
    retry: "Retry",
    retryFor: (command) => `Read ${command}’s status again`,
    notAdded: "Not added",
    added: "Added",
    needsRepair: "Needs repair",
    add: "Add to PATH",
    addFor: (command) => `Add ${command} to PATH`,
    remove: "Remove",
    removeFor: (command) => `Remove ${command} from PATH`,
    repair: "Repair",
    repairFor: (command) => `Repair ${command} on PATH`,
    revealFinder: "Show in Finder",
    revealExplorer: "Show in File Explorer",
    revealFor: (reveal, command) => `${reveal}: the existing ${command}`,
    adminToAdd: "macOS asks for an administrator password to add it",
    theirsLink: "You made this link yourself, so Catch won’t remove it",
    theirsEntry: "You added this Path entry yourself, so Catch won’t remove it",
    taken: (command) =>
      `Something else named ${command} is already here. Catch won’t replace it; move it away to add`,
    movedLink: "Catch has moved, and this link still points where it was",
    movedLinkAdmin:
      "Catch has moved, and this link still points where it was; macOS asks for an administrator password to repair it",
    movedEntry: "Catch has moved, and this Path entry still points to the folder it was in",
    unreadable: (path) => `Can’t read ${path}, so Catch leaves it alone. Check its permissions, then retry`,
    consequenceLink: (command, folder) =>
      `Once added, ${command} runs in any terminal. Remove the link Catch added here before deleting Catch, or it stays in ${folder}.`,
    consequenceEntry: (command) =>
      `Once added, ${command} runs in new terminals and agents; reopen ones already open. Uninstalling Catch removes the entry Catch added.`,
    cannotAdd: "Couldn’t add to PATH",
    cannotRemove: "Couldn’t remove from PATH",
    cannotRepair: "Couldn’t repair the command on PATH",
    cannotReveal: "Couldn’t show where it is",
  },
);

type Messages = (typeof messages)[Locale];

type Change = "add" | "remove" | "repair";

/** What the row says and offers for each state, decided in one place. */
type Shown = {
  meta: string | null;
  hint: string | null;
  action: Change | "reveal" | "retry" | null;
};

/**
 * The app's command on `PATH` (ADR-0015 §3): a link in `/usr/local/bin` on macOS, the CLI's folder in
 * the user's `Path` on Windows, added and removed only when the user asks, and only what Catch added.
 */
export function TerminalCommandSettings() {
  const api = useApi();
  const client = useQueryClient();
  const t = useMessages(messages);
  const shortPath = useShortPath();
  const hintId = useId();
  const read = useQuery(terminalCommandQuery(api));
  const change = useMutation({
    mutationFn: (asked: Change) =>
      asked === "remove" ? api.removeTerminalCommand() : api.addTerminalCommand(),
    // Only a fresh read tells what is there now, such as nothing after the user closed the password
    // dialog; the button stays running until it answers.
    onSettled: () => client.invalidateQueries({ queryKey: sourceKeys.terminalCommand }),
  });
  const reveal = useMutation({ mutationFn: () => api.revealTerminalCommand() });
  const reread = usePendingAction(() => client.refetchQueries({ queryKey: sourceKeys.terminalCommand }));
  const view = useReadView(read, {
    title: t.cannotRead,
    reading: <SkeletonRows count={1} label={t.reading} />,
  });
  if (!view.ready) return view.shown;
  const { command, cli_included: included, location, state } = view.data;
  if (!included) return null;
  const shown = present(state, command, t);
  const asked = isChange(shown.action) ? shown.action : null;
  const failed = { add: t.cannotAdd, remove: t.cannotRemove, repair: t.cannotRepair }[
    change.variables ?? "add"
  ];
  const folder = location.slice(0, Math.max(location.lastIndexOf("/"), 1));
  const labels = {
    add: [t.add, t.addFor(command)],
    remove: [t.remove, t.removeFor(command)],
    repair: [t.repair, t.repairFor(command)],
  } as const;
  return (
    <>
      <h2 className="settings-subtitle">{t.terminalCommand}</h2>
      <p className="settings-description">{t.description}</p>
      {read.isError && (
        <SettingsProblem read failed={t.cannotRefresh} error={read.error}>
          <Button onClick={() => read.refetch()} pending={read.isFetching}>
            {t.retry}
          </Button>
        </SettingsProblem>
      )}
      <ul className="settings-card" aria-label={t.terminalCommand}>
        <li className="settings-row" data-kind="agent">
          <div className="settings-row-main">
            <span className="settings-row-name">{command}</span>
            <div>
              <code className="settings-path">{shortPath(location)}</code>
            </div>
            {shown.hint !== null && (
              <span id={hintId} className="settings-row-hint">
                {shown.hint}
              </span>
            )}
            {/* Whose it is cannot be told, so nothing is offered to change until it is read. */}
            {state.kind === "unreadable" && (
              <ProblemText as="span" className="settings-problem" detail={state.detail}>
                {t.unreadable(shortPath(state.path))}
              </ProblemText>
            )}
            {change.isError && <SettingsProblem failed={failed} error={change.error} />}
            {reveal.isError && <SettingsProblem failed={t.cannotReveal} error={reveal.error} />}
          </div>
          <div className="settings-source-status">
            {shown.meta !== null && <span className="settings-meta">{shown.meta}</span>}
            {asked !== null && (
              <Button
                small
                variant={asked === "remove" ? "ghost" : undefined}
                aria-label={labels[asked][1]}
                aria-describedby={shown.hint === null ? undefined : hintId}
                pending={change.isPending}
                onClick={() => change.mutate(asked)}
              >
                {labels[asked][0]}
              </Button>
            )}
            {shown.action === "reveal" && (
              <RevealButton command={command} pending={reveal.isPending} onReveal={() => reveal.mutate()} />
            )}
            {shown.action === "retry" && (
              <Button small aria-label={t.retryFor(command)} pending={reread.pending} onClick={reread.start}>
                {t.retry}
              </Button>
            )}
          </div>
        </li>
      </ul>
      <p className="settings-hint">
        {isWindows ? t.consequenceEntry(command) : t.consequenceLink(command, shortPath(folder))}
      </p>
    </>
  );
}

function present(state: TerminalCommandState, command: string, t: Messages): Shown {
  switch (state.kind) {
    case "absent":
      return { meta: t.notAdded, hint: state.needs_admin ? t.adminToAdd : null, action: "add" };
    case "added":
      return { meta: t.added, hint: null, action: "remove" };
    case "theirs":
      return { meta: t.added, hint: isWindows ? t.theirsEntry : t.theirsLink, action: null };
    case "taken":
      return { meta: null, hint: t.taken(command), action: "reveal" };
    case "moved":
      return {
        meta: t.needsRepair,
        hint: isWindows ? t.movedEntry : state.needs_admin ? t.movedLinkAdmin : t.movedLink,
        action: "repair",
      };
    case "unreadable":
      return { meta: null, hint: null, action: "retry" };
  }
}

function isChange(action: Shown["action"]): action is Change {
  return action === "add" || action === "remove" || action === "repair";
}

function RevealButton({
  command,
  pending,
  onReveal,
}: {
  command: string;
  pending: boolean;
  onReveal: () => void;
}) {
  const t = useMessages(messages);
  const label = isWindows ? t.revealExplorer : t.revealFinder;
  return (
    <Button small aria-label={t.revealFor(label, command)} pending={pending} onClick={onReveal}>
      {label}
    </Button>
  );
}
