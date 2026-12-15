import { createContext } from "react";

export type LibrarySource =
  | { kind: "settings" }
  | { kind: "home" }
  | { kind: "projects" }
  | {
      kind: "project";
      project: string;
      label: string;
    };
export type LibraryOrigin = LibrarySource & {
  root: string;
  selection?: { kind: "file"; relative: string } | { kind: "unavailable"; error: unknown };
};
export function libraryProject(source: LibrarySource) {
  return source.kind === "project" ? source.project : null;
}
export const BrowseLibrary = createContext<(origin: LibraryOrigin, trigger?: HTMLElement) => void>(() => {});
