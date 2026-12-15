import { useQuery } from "@tanstack/react-query";

import { useApi } from "../api";
import { homeDirQuery } from "../queries/app";

export function useHomeDirectory(): string | undefined {
  const api = useApi();
  return useQuery(homeDirQuery(api)).data;
}

/**
 * Writes a path as the design does, from the home directory as `~` (`~/.claude/projects`). Only
 * where paths use `/`: File Explorer users know `C:\Users\…`, not `~`. Until the home directory is
 * read, paths show in full.
 */
export function useShortPath(): (path: string) => string {
  const home = useHomeDirectory();
  return (path) => {
    if (home === undefined || !home.startsWith("/")) return path;
    const root = home.replace(/\/+$/u, "");
    return path === root || path.startsWith(`${root}/`) ? `~${path.slice(root.length)}` : path;
  };
}
