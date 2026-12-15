import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";

import { useApi, type FolderAccess, type ProtectedFolder, errorDetail, failureSentence } from "../api";
import { defineMessages, useLocale, useMessages } from "../lib/i18n";
import { refreshReadsInProtectedFolders } from "../queries/changes";
import { folderAccessQuery, projectKeys } from "../queries/projects";
import { Button } from "../shared/Button";
import { usePendingAction } from "../shared/pending";
import { Spinner } from "../shared/Spinner";
import "./FolderAccess.css";
import { ProblemText } from "./ProblemText";

const messages = defineMessages(
  {
    folderName: (folder: ProtectedFolder) =>
      ({ desktop: "桌面", documents: "文稿", downloads: "下载", icloud_drive: "iCloud 云盘" })[folder],
    inFolder: (name: string) => `在「${name}」中`,
    askTitle: (name: string) => `这个项目在「${name}」里`,
    askBody:
      "需要 macOS 允许，Catch 才能读取 Agent 在这里写出的文件和项目 README。Catch 只读取，不会修改这些文件。点「继续」后，macOS 会询问一次。",
    continue: "继续",
    waiting: "正在等 macOS 的回答…",
    deniedTitle: (name: string) => `macOS 没有允许 Catch 访问「${name}」`,
    deniedBody: (name: string) =>
      `所以读不到这里的文件，对话记录不受影响。要显示资料，请在 系统设置 › 隐私与安全性 › 文件与文件夹 中为 Catch 打开「${name}」，之后这里会自动更新。`,
    openSettings: "打开系统设置",
    grant: "授权读取",
    notReadYet: "这里的文件和 README 要等 macOS 允许后才读取",
    notAllowed: "macOS 未允许 Catch 读取这里的文件",
    cannotRequest: "没能请求访问",
    cannotOpenSettings: "没能打开系统设置",
    groupingTitle: "部分对话尚未确认项目归属",
    groupingBody: (name: string) => `识别主仓库需要访问「${name}」。对话仍可浏览，授权后会自动重新归组。`,
    groupingDenied: (name: string) =>
      `macOS 未允许访问「${name}」，部分对话的项目归属仍待确认。请在系统设置中打开访问权限，之后会自动重试。`,
    allowFolder: (name: string) => `允许访问${name}`,
  },
  {
    folderName: (folder) =>
      ({ desktop: "Desktop", documents: "Documents", downloads: "Downloads", icloud_drive: "iCloud Drive" })[
        folder
      ],
    inFolder: (name) => `In ${name}`,
    askTitle: (name) => `This project is in ${name}`,
    askBody:
      "Catch needs macOS to allow it before it can read the files agents wrote here and the project’s README. Catch only reads them and never changes them. After you continue, macOS asks once.",
    continue: "Continue",
    waiting: "Waiting for macOS…",
    deniedTitle: (name) => `macOS hasn’t allowed Catch to access ${name}`,
    deniedBody: (name) =>
      `So the files here can’t be read; conversations aren’t affected. To show them, turn on ${name} for Catch in System Settings › Privacy & Security › Files and Folders. This updates on its own afterwards.`,
    openSettings: "Open System Settings",
    grant: "Allow reading",
    notReadYet: "Files and the README here are read once macOS allows it",
    notAllowed: "macOS hasn’t allowed Catch to read the files here",
    cannotRequest: "Couldn’t ask for access",
    cannotOpenSettings: "Couldn’t open System Settings",
    groupingTitle: "Some conversations are awaiting project grouping",
    groupingBody: (name) =>
      `Identifying their repository needs access to ${name}. Conversations remain readable and regroup automatically after access is granted.`,
    groupingDenied: (name) =>
      `macOS denied access to ${name}, so some project identities remain unconfirmed. Enable access in System Settings to retry automatically.`,
    allowFolder: (name) => `Allow access to ${name}`,
  },
);

/**
 * The folders macOS protects that hold projects (ADR-0011), and the one a project is in. Until the
 * list is read, no project is in one: nothing is offered that the answer could take back.
 */
export function useFolderAccess() {
  const api = useApi();
  const query = useQuery(folderAccessQuery(api));
  const all = query.data ?? [];
  const of = (projectId: string): FolderAccess | undefined =>
    all.find((access) => access.project_ids.includes(projectId));
  return {
    all,
    /** Why the list could not be read at all, so a page can say so instead of showing none. */
    failure: query.isError && query.data === undefined ? query.error : null,
    retrying: query.isFetching,
    retry: () => query.refetch(),
    /** The folder `projectId` is in, while Catch does not read there. */
    unread: (projectId: string) => {
      const access = of(projectId);
      return access?.state === "allowed" ? undefined : access;
    },
  };
}

/**
 * Keeps what macOS answered current while Catch runs. The user changes it in System Settings, where
 * nothing Catch stores changes with it, so it is read again whenever they come back to the window;
 * once an answer changed, what Catch reads in those folders is read again too.
 */
export function useFolderAnswers() {
  const api = useApi();
  const client = useQueryClient();
  const { data } = useQuery(folderAccessQuery(api));
  const answers = data?.map((access) => `${access.folder}:${access.state}`).join(" ");
  const last = useRef(answers);
  useEffect(() => {
    let stop: (() => void) | undefined;
    let cancelled = false;
    void api
      .onWindowFocused(() => void client.invalidateQueries({ queryKey: projectKeys.folderAccess }))
      .then((unsubscribe) => {
        if (cancelled) unsubscribe();
        else stop = unsubscribe;
      });
    return () => {
      cancelled = true;
      stop?.();
    };
  }, [api, client]);
  useEffect(() => {
    if (answers === undefined) return;
    if (last.current !== undefined && last.current !== answers) void refreshReadsInProtectedFolders(client);
    last.current = answers;
  }, [answers, client]);
}

/** The folder's name as Finder shows it. */
export function useFolderName(): (folder: ProtectedFolder) => string {
  return useMessages(messages).folderName;
}

/**
 * The one step that changes a folder Catch does not read: asking macOS, which shows its question
 * while the request runs, when it was never asked; opening System Settings when it refused. The
 * lists read again once the answer is written.
 */
function useFolderStep(access: FolderAccess) {
  const api = useApi();
  const t = useMessages(messages);
  const locale = useLocale();
  const denied = access.state === "denied";
  const action = useMutation({
    mutationFn: (openSettings: boolean) =>
      openSettings ? api.openPrivacySettings() : api.requestFolderAccess(access.folder),
  });
  const wait = usePendingAction(() => action.mutateAsync(denied).catch(() => {}));
  return {
    denied,
    pending: wait.pending,
    shown: wait.shown,
    waitingOnMacOS: wait.pending && !(action.variables ?? denied),
    run: wait.start,
    failure:
      action.error === null
        ? null
        : failureSentence(action.variables ? t.cannotOpenSettings : t.cannotRequest, action.error, locale),
    /** The failing system's own words behind `failure`, for 「详情」. */
    technical: errorDetail(action.error),
  };
}

/** Says which protected folder a project is in, where its files are not read yet. */
function FolderBadge({ folder }: { folder: ProtectedFolder }) {
  const t = useMessages(messages);
  return <span className="folder-badge">{t.inFolder(t.folderName(folder))}</span>;
}

/** Under a project in a list: why its files are not read, and the next step as a text action. */
export function FolderHint({ access }: { access: FolderAccess }) {
  const t = useMessages(messages);
  const step = useFolderStep(access);
  return (
    <div className="folder-action">
      <FolderBadge folder={access.folder} />
      <span className={step.denied ? "folder-action-denied" : undefined}>
        {step.denied ? t.notAllowed : t.notReadYet}
      </span>
      <button
        type="button"
        className="folder-action-link"
        aria-disabled={step.pending || undefined}
        aria-busy={step.pending || undefined}
        data-pending={step.pending || undefined}
        onClick={step.run}
      >
        {step.shown && <Spinner />}
        {step.waitingOnMacOS ? t.waiting : `${step.denied ? t.openSettings : t.grant} ›`}
      </button>
      {step.failure !== null && (
        <ProblemText as="span" className="folder-action-failed" role="status" detail={step.technical}>
          {step.failure}
        </ProblemText>
      )}
    </div>
  );
}

/** The next step for a folder as a button, where folders are listed with their state. */
export function FolderStep({ access }: { access: FolderAccess }) {
  const t = useMessages(messages);
  const step = useFolderStep(access);
  return (
    <div className="folder-action">
      {step.failure !== null && (
        <ProblemText as="span" className="folder-action-failed" role="status" detail={step.technical}>
          {step.failure}
        </ProblemText>
      )}
      <Button small variant={step.denied ? "secondary" : "primary"} pending={step.pending} onClick={step.run}>
        {step.waitingOnMacOS ? t.waiting : step.denied ? t.openSettings : t.continue}
      </Button>
    </div>
  );
}

/**
 * Where a project's files are read: why Catch does not read them yet and the one step that changes
 * it. The system's own question comes only after the user chose to continue.
 */
export function FolderNotice({ access, grouping = false }: { access: FolderAccess; grouping?: boolean }) {
  const t = useMessages(messages);
  const step = useFolderStep(access);
  const name = t.folderName(access.folder);
  const title = grouping ? t.groupingTitle : step.denied ? t.deniedTitle(name) : t.askTitle(name);
  return (
    <section className="folder-notice" data-state={access.state} aria-label={title}>
      <div className="folder-notice-text">
        <h3 className="folder-notice-title">{title}</h3>
        <p className="folder-notice-body">
          {grouping
            ? step.denied
              ? t.groupingDenied(name)
              : t.groupingBody(name)
            : step.denied
              ? t.deniedBody(name)
              : t.askBody}
        </p>
        {step.failure !== null && (
          <ProblemText className="folder-notice-failed" role="status" detail={step.technical}>
            {step.failure}
          </ProblemText>
        )}
      </div>
      <Button variant={step.denied ? "secondary" : "primary"} pending={step.pending} onClick={step.run}>
        {step.waitingOnMacOS
          ? t.waiting
          : step.denied
            ? t.openSettings
            : grouping
              ? t.allowFolder(name)
              : t.continue}
      </Button>
    </section>
  );
}
