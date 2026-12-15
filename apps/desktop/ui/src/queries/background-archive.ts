import { queryOptions } from "@tanstack/react-query";
import type { Api } from "../api";

// Native preference and live OS authorization: refresh when this region mounts or regains focus.
export const backgroundArchiveKeys = { settings: ["background-archive"] as const };
export function backgroundArchiveQuery(api: Api) {
  return queryOptions({
    staleTime: 0,
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
    queryKey: backgroundArchiveKeys.settings,
    queryFn: () => api.backgroundArchiveSettings(),
  });
}
