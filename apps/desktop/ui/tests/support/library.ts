import type { LibraryFolders } from "../../src/api";

/** Explicit registered paths; project metadata is supplied separately by tests that need it. */
export function libraryListing(paths: string[], initial: string | null = null): LibraryFolders {
  return { files: {}, folders: paths.map((path) => ({ path, project_id: path })), projects: [], initial };
}
