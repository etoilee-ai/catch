import { createContext, useContext, useEffect, useState } from "react";

import type { LibraryFolders } from "../api";
import type { LibraryListing } from "../queries/library";
import type { LibraryOrigin } from "./library-navigation";
import { libraryFileTitle } from "./library-document";

export type ReadingPosition = {
  id: string;
  top: number;
  first: number;
  block: number;
  offset: number;
  logs: number[];
  expandedCode?: number[];
};
type Bookmark = { path: string; id?: string };
type Files = LibraryFolders["files"];

export function readingHistory() {
  return {
    lastFiles: new Map<string | null, Bookmark>(),
    byFolder: new Map<string, Bookmark>(),
    positions: new Map<string, ReadingPosition>(),
    expanded: new Map<string, boolean>(),
  };
}

export const ReadingHistory = createContext<ReturnType<typeof readingHistory> | null>(null);
export function useHistory() {
  const history = useContext(ReadingHistory);
  if (!history) throw new Error("Missing library host");
  return history;
}

export function currentPath(files: Files, mark: Bookmark) {
  if (!mark.id || files[mark.path]?.[0] === mark.id) return mark.path;
  // A recycled filename must never silently select a different conversation.
  return (
    Object.keys(files).find((path) => files[path]?.[0] === mark.id) ?? (files[mark.path] ? "" : mark.path)
  );
}

export function fileLabel(files: Files, path: string) {
  return files[path]?.[1] || libraryFileTitle(path.split("/").at(-1) ?? "");
}

export function useReadingSelection(
  origin: LibraryOrigin,
  key: string | null,
  daily: boolean,
  listing: LibraryListing | undefined,
) {
  const history = useHistory();
  const [choice, setChoice] = useState<{ key: string | null; mark: Bookmark } | null>(null);
  const previous = history.lastFiles.get(key);
  const initial = origin.selection;
  const mark: Bookmark | undefined =
    choice?.key === key
      ? choice.mark
      : initial
        ? { path: initial.kind === "file" ? initial.relative : "" }
        : previous;
  const candidate = mark && listing ? currentPath(listing.files, mark) : "";
  const [folder, name] = candidate.split("/");
  const selected = !daily || listing?.documents?.[folder!]?.includes(name!) ? candidate : "";
  // Keep the last successful body query alive if the file vanishes between polls.
  const id = listing?.files[selected]?.[0] ?? mark?.id;
  // A directly opened conversation initially comes with just its verified path.
  // Bind it once, before a later polling result can rename or reuse that path.
  if (selected && id && (mark?.id !== id || mark.path !== selected))
    setChoice({ key, mark: { path: selected, id } });
  useEffect(() => {
    if (!selected) return;
    const saved = { path: selected, id };
    history.lastFiles.set(key, saved);
    if (!daily) {
      history.lastFiles.set(null, saved);
      history.byFolder.set(selected.split("/")[0]!, saved);
    }
  }, [history, daily, key, selected, id]);

  return {
    selected,
    identity: id ?? selected,
    title: selected && listing ? fileLabel(listing.files, selected) : "",
    hasInitial: Boolean(mark?.path || initial),
    choose(path: string) {
      setChoice({ key, mark: { path, id: listing?.files[path]?.[0] } });
    },
  };
}
