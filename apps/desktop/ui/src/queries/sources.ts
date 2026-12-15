import { queryOptions } from "@tanstack/react-query";

import type { Api } from "../api";

export const sourceKeys = {
  health: ["source-health"] as const,
  locations: ["source-locations"] as const,
  directories: ["source-directories"] as const,
  excludedDirs: ["excluded-dirs"] as const,
  skills: ["agent-skills"] as const,
  terminalCommand: ["terminal-command"] as const,
};

/** How each agent's sessions were last read, with the files that could not be. */
export function sourceHealthQuery(api: Api) {
  return queryOptions({ queryKey: sourceKeys.health, queryFn: () => api.sourceHealth() });
}

/** Where each agent keeps its sessions; the shell reads them without any stored data. */
export function sourceLocationsQuery(api: Api) {
  return queryOptions({ queryKey: sourceKeys.locations, queryFn: () => api.sourceLocations() });
}

export function sourceDirectoriesQuery(api: Api) {
  return queryOptions({ queryKey: sourceKeys.directories, queryFn: () => api.sourceDirectories() });
}

export function excludedDirsQuery(api: Api) {
  return queryOptions({ queryKey: sourceKeys.excludedDirs, queryFn: () => api.excludedDirs() });
}

/** Where each agent reads Catch's Skill and what is there (ADR-0015 §6). */
export function agentSkillsQuery(api: Api) {
  return queryOptions({ queryKey: sourceKeys.skills, queryFn: () => api.agentSkills() });
}

/** Where the app's command goes on `PATH` and whose what is there (ADR-0015 §3). */
export function terminalCommandQuery(api: Api) {
  return queryOptions({ queryKey: sourceKeys.terminalCommand, queryFn: () => api.terminalCommand() });
}
