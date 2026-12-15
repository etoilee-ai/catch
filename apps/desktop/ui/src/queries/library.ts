import { queryOptions } from "@tanstack/react-query";
import type { Api, LibraryFolders } from "../api";

// Only observed reads poll; closing the reader or collapsing a folder releases its timer.
// Disk edits have no DataChanged event. A failed read keeps its explicit retry instead of a loop.
const diskReads = {
  refetchInterval: (query: { state: { status: string } }) => (query.state.status === "error" ? false : 2000),
  refetchIntervalInBackground: false,
};

const ALL = ["library-reader"] as const;
export const libraryKeys = {
  all: ALL,
  folders: (root: string, project: string | null) => [...ALL, root, "folders", project] as const,
  documents: (root: string, folder: string) => [...ALL, root, "documents", folder] as const,
  body: (root: string, path: string) => [...ALL, root, "body", path] as const,
};

export interface LibraryListing extends LibraryFolders {
  documents?: Record<string, string[]>;
}

export function libraryFoldersQuery(
  api: Api,
  root: string,
  project: string | null,
  since: number | null = null,
) {
  return queryOptions({
    ...diskReads,
    queryKey: [...libraryKeys.folders(root, project), since],
    queryFn: async (): Promise<LibraryListing> => {
      const [listing, today] = await Promise.all([
        api.libraryFolders(project),
        since === null ? undefined : api.libraryToday(since),
      ]);
      if (today === undefined) return listing;
      const documents = Object.fromEntries(today);
      return {
        ...listing,
        folders: listing.folders.filter((folder) => documents[folder.path] !== undefined),
        initial: null,
        documents,
      };
    },
  });
}
export function libraryDocumentsQuery(api: Api, root: string, folder: string) {
  return queryOptions({
    ...diskReads,
    queryKey: libraryKeys.documents(root, folder),
    queryFn: () => api.libraryDocuments(folder),
  });
}
export function libraryBodyQuery(api: Api, root: string, path: string, identity: string) {
  return queryOptions({
    ...diskReads,
    queryKey: [...libraryKeys.body(root, path), identity],
    queryFn: () => api.libraryBody(path),
  });
}
