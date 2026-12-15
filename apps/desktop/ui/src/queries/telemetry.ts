import { queryOptions } from "@tanstack/react-query";

import type { Api } from "../api";

export const telemetryKeys = {
  settings: ["telemetry-settings"] as const,
};

/** The two reporting switches and the diagnostic ID, as the shell stores them. */
export function telemetrySettingsQuery(api: Api) {
  return queryOptions({ queryKey: telemetryKeys.settings, queryFn: () => api.telemetrySettings() });
}
