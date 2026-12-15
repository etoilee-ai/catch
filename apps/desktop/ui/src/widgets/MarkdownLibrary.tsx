import { useQuery, useQueryClient } from "@tanstack/react-query";
import { MarkdownGenerationRow } from "./MarkdownGenerationRow";
import { BrowseLibrary } from "./library-navigation";
import { useContext, useState } from "react";
import { errorDetail, useApi } from "../api";
import { defineMessages, useLocale, useMessages } from "../lib/i18n";
import { isWindows } from "../lib/platform";
import { appKeys, markdownLibraryQuery } from "../queries/app";
import { FolderIcon } from "../shared/Icon";
import { MoreMenu, type MoreItem } from "../shared/MoreMenu";
import { Tooltip } from "../shared/Tooltip";
import { LibraryReadButton } from "../shared/LibraryReadButton";
import { CopyContext } from "./CopyContext";
import { useShortPath } from "./paths";
import { Button } from "../shared/Button";
import { usePendingAction } from "../shared/pending";
import { ProblemText } from "./ProblemText";
import { useReadView } from "./ReadView";
import "./MarkdownLibrary.css";

const messages = defineMessages(
  {
    title: "Markdown 会话库",
    description: "每段对话保存为一份 Markdown 文件。会话库中的 AGENTS.md 会告诉 Agent 如何查找原文。",
    location: "保存位置",
    locationMenu: "会话库位置操作",
    projectMenu: "项目会话文件操作",
    copyProject: "复制项目上下文",
    openFinder: "在 Finder 中打开会话库",
    openExplorer: "在文件资源管理器中打开会话库",
    project: "打开会话文件夹",
    change: "更改位置…",
    pick: "选择保存会话库的文件夹",
    cloud: "如果此目录开启了云同步，会话正文和手写批注也会同步到云端及其他设备。",
    move: "迁移会话库",
    cancel: "取消",
    confirm: (path: string) =>
      `已有会话文件将移入 ${path} 下的 Catch Sessions 文件夹。手动编辑过的文件会在原位置保留一份。之后的会话也会保存到新位置。`,
    failed: "没能完成会话库操作。请检查文件夹权限或选择其他位置，然后重试。",
    readFailed: "读不到 Markdown 会话库的位置",
  },
  {
    title: "Markdown conversation library",
    description:
      "Each conversation is a Markdown file. AGENTS.md tells agents how to find the original text.",
    location: "Save location",
    locationMenu: "Library location actions",
    projectMenu: "Project conversation file actions",
    copyProject: "Copy project context",
    openFinder: "Open library in Finder",
    openExplorer: "Open library in File Explorer",
    project: "Open conversations folder",
    change: "Change location…",
    pick: "Choose a parent folder for the library",
    cloud:
      "If this folder syncs to the cloud, conversation text and your notes will also sync to the cloud and other devices.",
    move: "Move library",
    cancel: "Cancel",
    confirm: (path: string) =>
      `Existing conversation files will move into Catch Sessions under ${path}. Edited files will also stay in their original location. Future conversations will be saved in the new folder.`,
    failed:
      "Couldn't complete the library action. Check folder permissions or choose another location, then retry.",
    readFailed: "Couldn't read the Markdown library location",
  },
);

type Scope = [project: string | null, agent: string | null, conversation: string | null];

function useLibrary(scope: Scope) {
  const api = useApi();
  const t = useMessages(messages);
  const view = useReadView(useQuery(markdownLibraryQuery(api)), { title: t.readFailed, reading: null });
  const [problem, setProblem] = useState<{ error: unknown } | null>(null);
  async function attempt(action: () => Promise<void>) {
    setProblem(null);
    try {
      await action();
    } catch (error) {
      setProblem({ error });
    }
  }
  const open = usePendingAction(() => attempt(() => api.openMarkdown(...scope)));
  const failure = problem && (
    <ProblemText role="alert" detail={errorDetail(problem.error)}>
      {t.failed}
    </ProblemText>
  );
  return { view, open, failure, attempt };
}

export function useProjectLibraryActions(project: string | null, fileItems: MoreItem[]) {
  const api = useApi();
  const t = useMessages(messages);
  const locale = useLocale();
  const { open, failure } = useLibrary([project, null, null]);
  return {
    menu: project !== null && (
      <div className="library-project-actions">
        <CopyContext
          key={project}
          what="project"
          label={t.copyProject}
          shortcut
          read={() => api.projectContext(project, locale)}
          menu={{
            label: t.projectMenu,
            fileItems,
            items: [{ label: t.project, onSelect: open.start }],
            pending: open.pending,
          }}
        />
      </div>
    ),
    feedback: project !== null && failure && <div className="library-project-feedback">{failure}</div>,
  };
}

function compactPath(path: string) {
  const separator = path.includes("/") ? "/" : "\\";
  const parts = path.split(separator).filter(Boolean);
  return parts.length <= 3 || (parts[0] === "~" && parts.length === 4)
    ? path
    : ["…", ...parts.slice(-2)].join(separator);
}

export function MarkdownLibrary() {
  const browse = useContext(BrowseLibrary);
  const api = useApi();
  const t = useMessages(messages);
  const client = useQueryClient();
  const shortPath = useShortPath();
  const openLabel = isWindows ? t.openExplorer : t.openFinder;
  const [destination, setDestination] = useState<string | null>(null);
  const { view, open, failure, attempt } = useLibrary([null, null, null]);
  const pick = usePendingAction(() => attempt(async () => setDestination(await api.pickDirectory(t.pick))));
  const move = usePendingAction(() =>
    attempt(async () => {
      if (!destination) return;
      const location = await api.moveMarkdownLibrary(destination);
      client.setQueryData(appKeys.markdownLibrary, location);
      setDestination(null);
    }),
  );
  if (!view.ready) return view.shown;
  return (
    <section className="markdown-library" aria-label={t.title}>
      <div className="markdown-library-heading">
        <h2 className="markdown-library-title">{t.title}</h2>
        {view.data && (
          <LibraryReadButton
            scope="settings"
            onClick={(event) => browse({ kind: "settings", root: view.data! }, event.currentTarget)}
          />
        )}
      </div>
      <p className="settings-description">{t.description}</p>
      <div className="settings-card markdown-library-card">
        <MarkdownGenerationRow />
        {view.data && (
          <div className="settings-row markdown-library-location">
            <div className="settings-row-main markdown-location">
              <span className="markdown-location-label">{t.location}</span>
              <span className="markdown-location-path" title={view.data}>
                {compactPath(shortPath(view.data))}
              </span>
            </div>
            <div className="markdown-location-actions">
              <Tooltip hint align="end" content={openLabel}>
                {(describedBy) => (
                  <Button
                    variant="ghost"
                    small
                    data-icon-only=""
                    pending={open.pending}
                    disabled={move.pending || pick.pending}
                    onClick={open.start}
                    aria-label={openLabel}
                    aria-describedby={describedBy}
                    aria-description={view.data ?? undefined}
                    icon={<FolderIcon />}
                  />
                )}
              </Tooltip>
              <MoreMenu
                floating
                label={t.locationMenu}
                pending={pick.pending || move.pending}
                disabled={open.pending || destination !== null}
                items={[{ label: t.change, onSelect: pick.start }]}
              />
            </div>
          </div>
        )}
        {destination && (
          <div className="settings-row">
            <span className="settings-row-main">
              {t.confirm(destination)} <strong>{t.cloud}</strong>
            </span>
            <Button disabled={move.pending} onClick={() => setDestination(null)}>
              {t.cancel}
            </Button>
            <Button pending={move.pending} onClick={move.start}>
              {t.move}
            </Button>
          </div>
        )}
        {failure && <div className="markdown-library-problem">{failure}</div>}
      </div>
    </section>
  );
}

function FirstFolder() {
  const shortPath = useShortPath();
  const { view, open, failure } = useLibrary([null, null, null]);
  if (!view.ready) return view.shown;
  return (
    <>
      {view.data && (
        <Button
          small
          variant="ghost"
          pending={open.pending}
          onClick={open.start}
          icon={<FolderIcon />}
          title={view.data}
        >
          {compactPath(shortPath(view.data))}
        </Button>
      )}
      {failure}
    </>
  );
}

export function FirstMarkdown({ onEditing }: { onEditing?: (editing: boolean) => void }) {
  return <MarkdownGenerationRow folder={<FirstFolder />} onEditing={onEditing} />;
}
