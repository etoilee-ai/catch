import { useQuery } from "@tanstack/react-query";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useApi, type LibraryFolder as Folder } from "../api";
import { defineMessages, useMessages } from "../lib/i18n";
import { FolderIcon, Icon } from "../shared/Icon";
import { useProjectLabel } from "../shared/projectLabels";
import { libraryDocumentsQuery, type LibraryListing } from "../queries/library";
import type { LibraryOrigin } from "./library-navigation";
import { useReadView, type ReadView } from "./ReadView";
import { LibraryEmpty, LibraryListSkeleton, LibraryUpdateFailure } from "./LibraryStates";
import { libraryFolderTitle } from "./library-document";
import { currentPath, fileLabel, useHistory } from "./library-history";

const messages = defineMessages(
  {
    failed: "无法读取会话库，请检查文件是否存在及读取权限。",
    hidden: "已隐藏项目",
    archived: "仅归档项目",
  },
  {
    failed: "Could not read the library. Check that the file exists and is readable.",
    hidden: "Hidden projects",
    archived: "Archived-only projects",
  },
);

const RevealLibraryGroup = createContext<() => void>(() => {});

type TreeProps = {
  origin: LibraryOrigin;
  selected: string;
  pick: (path: string) => void;
  filter: string;
};

export function LibraryTree({
  view,
  clear,
  ...props
}: TreeProps & { view: ReadView<LibraryListing>; clear: () => void }) {
  if (!view.ready) return view.shown;
  if (!view.data.folders.length) return <LibraryEmpty kind={view.data.documents ? "noToday" : "noFiles"} />;
  return <LibraryProjects {...props} data={view.data} clear={clear} />;
}

function LibraryProjects({ data, clear, ...props }: TreeProps & { data: LibraryListing; clear: () => void }) {
  const t = useMessages(messages);
  const current = useProjectLabel(data.projects.filter((p) => p.state === "current").map((p) => p.summary));
  const hidden = useProjectLabel(data.projects.filter((p) => p.state === "hidden").map((p) => p.summary));
  const archived = useProjectLabel(data.projects.filter((p) => p.state === "archived").map((p) => p.summary));
  const projects = new Map(data.projects.map((p) => [p.summary.id, p]));
  const label = (folder: Folder) => {
    const project = projects.get(folder.project_id);
    if (project) return { current, hidden, archived }[project.state](project.summary);
    return props.origin.kind === "project" && folder.path === data.initial
      ? props.origin.label
      : current({ id: folder.project_id, name: libraryFolderTitle(folder.path) });
  };
  const row = (folder: Folder) => (
    <LibraryFolder
      key={folder.path}
      folder={folder.path}
      label={label(folder)}
      {...props}
      documents={data.documents?.[folder.path]}
      files={data.files}
      root={props.origin.root}
      initial={
        props.selected
          ? props.selected.startsWith(folder.path + "/")
          : Boolean(data.documents) || folder.path === data.initial
      }
      auto={
        props.origin.kind === "project" &&
        folder.path === data.initial &&
        !props.selected &&
        !props.origin.selection
      }
    />
  );
  function rows(folders: Folder[]) {
    return (
      <>
        {folders.filter((folder) => folder.project_id !== "").map(row)}
        {folders.filter((folder) => folder.project_id === "").map(row)}
      </>
    );
  }
  const state = (folder: Folder) => projects.get(folder.project_id)?.state ?? "current";
  const groups = ["hidden", "archived"] as const;
  return (
    <>
      {props.origin.kind === "project" ? (
        data.folders.map(row)
      ) : (
        <>
          {rows(data.folders.filter((folder) => state(folder) === "current"))}
          {groups.map((key) => {
            const folders = data.folders.filter((folder) => state(folder) === key);
            return (
              folders.length > 0 && (
                <LibraryGroup key={key} id={key} label={t[key]} folders={folders} {...props}>
                  {rows(folders)}
                </LibraryGroup>
              )
            );
          })}
        </>
      )}
      {props.filter && <LibraryEmpty kind="noMatches" onClear={clear} />}
    </>
  );
}

function LibraryGroup({
  id,
  label,
  folders,
  filter,
  selected,
  children,
}: {
  id: string;
  label: string;
  folders: Folder[];
  filter: string;
  selected: string;
  children: ReactNode;
}) {
  const history = useHistory();
  const containsSelection = folders.some((folder) => selected.startsWith(folder.path + "/"));
  const key = "group:" + id;
  const [navigation, setNavigation] = useState({
    selected,
    expanded: containsSelection || history.expanded.get(key) === true,
  });
  if (navigation.selected !== selected) {
    setNavigation({ selected, expanded: containsSelection || navigation.expanded });
  }
  const show = navigation.expanded || Boolean(filter);
  function change(value: boolean) {
    setNavigation({ selected, expanded: value });
    history.expanded.set(key, value);
  }
  return (
    <div className="library-group" role="group" aria-label={label}>
      <button
        aria-expanded={show}
        onClick={() => change(!show)}
        onKeyDown={(event) => {
          if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
            event.preventDefault();
            change(event.key === "ArrowRight");
          }
        }}
      >
        <span aria-hidden="true">{show ? "▾" : "▸"}</span>
        <FolderIcon />
        <span className="library-row-label">{label}</span>
      </button>
      <RevealLibraryGroup value={() => change(true)}>
        {show && <div className="library-group-children">{children}</div>}
      </RevealLibraryGroup>
    </div>
  );
}

function LibraryFolder({
  root,
  folder,
  label,
  filter,
  initial,
  auto,
  selected,
  pick,
  documents,
  files,
}: {
  root: string;
  folder: string;
  label: string;
  filter: string;
  initial: boolean;
  auto: boolean;
  selected: string;
  pick: (p: string) => void;
  documents?: string[];
  files: LibraryListing["files"];
}) {
  const api = useApi(),
    t = useMessages(messages);
  const history = useHistory();
  const revealParents = useContext(RevealLibraryGroup);
  const [expanded, setExpandedState] = useState(initial || history.expanded.get(folder) === true);
  function setExpanded(value: boolean) {
    setExpandedState(value);
    history.expanded.set(folder, value);
  }
  const show = expanded || Boolean(filter);
  const query = useQuery({
    ...libraryDocumentsQuery(api, root, folder),
    enabled: show && documents === undefined,
  });
  const view = useReadView(query, {
    title: t.failed,
    reading: <LibraryListSkeleton />,
  });
  const ready = documents !== undefined || view.ready;
  const failed = documents === undefined && query.isError;
  const names = documents ?? (view.ready ? view.data : []);
  const initialRow = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (initial && !selected) initialRow.current?.scrollIntoView?.({ block: "nearest" });
  }, [initial, selected]);
  useEffect(() => {
    if (!auto || filter || !query.data) return;
    const previous = history.byFolder.get(folder);
    const path = previous && currentPath(files, previous);
    if (path?.startsWith(folder + "/") && query.data.includes(path.slice(folder.length + 1))) pick(path);
  }, [auto, folder, pick, filter, history, query.data, files]);
  const needle = filter.toLocaleLowerCase();
  const matches = names.filter(
    (name) =>
      !needle ||
      name.toLocaleLowerCase().includes(needle) ||
      fileLabel(files, folder + "/" + name)
        .toLocaleLowerCase()
        .includes(needle),
  );
  if (filter && ready && !matches.length && !failed) return null;
  return (
    <div className="library-folder">
      <button
        ref={initialRow}
        aria-expanded={show}
        title={folder}
        onClick={() => setExpanded(!expanded)}
        onKeyDown={(e) => {
          if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
            e.preventDefault();
            setExpanded(e.key === "ArrowRight");
          }
        }}
      >
        <span aria-hidden="true">{show ? "▾" : "▸"}</span> <FolderIcon />{" "}
        <span className="library-row-label">{label}</span>
      </button>
      {show && view.ready && failed && <LibraryUpdateFailure error={query.error} retry={query.refetch} />}
      {show &&
        (ready ? (
          matches.length ? (
            matches.map((name) => {
              const path = folder + "/" + name;
              return (
                <button
                  ref={selected === path ? scrollToSelected : undefined}
                  className="library-leaf"
                  title={name}
                  aria-label={name}
                  aria-current={selected === path || undefined}
                  key={name}
                  onClick={() => {
                    setExpanded(true);
                    revealParents();
                    pick(path);
                  }}
                >
                  <Icon size={14}>
                    <path d="M6 3h8l4 4v14H6z M14 3v5h4" />
                  </Icon>{" "}
                  <span className="library-row-label">{fileLabel(files, path)}</span>
                </button>
              );
            })
          ) : !filter ? (
            <LibraryEmpty kind="folderEmpty" />
          ) : null
        ) : (
          view.shown
        ))}
    </div>
  );
}

function scrollToSelected(button: HTMLButtonElement | null) {
  button?.scrollIntoView?.({ block: "nearest" });
}
