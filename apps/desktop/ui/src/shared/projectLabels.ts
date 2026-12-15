import type { Project } from "../api";
import { pendingProjectId } from "../lib/projectGroups";
import { defineMessages, useMessages } from "../lib/i18n";
import { projectPathHints } from "./projectPaths";

const messages = defineMessages(
  {
    unclassified: "未归类",
    pending: "待确认归属",
    withPath: (name: string, path: string) => `${name}（${path}）`,
  },
  {
    unclassified: "Unclassified",
    pending: "Pending project grouping",
    withPath: (name, path) => `${name} (${path})`,
  },
);

type NamedProject = Pick<Project, "id" | "name"> & Partial<Pick<Project, "color">>;

export function useProjectLabel(projects: readonly NamedProject[]): (project: NamedProject) => string {
  const t = useMessages(messages);
  const hints = projectPathHints(projects);
  return (project) => {
    if (project.id === pendingProjectId) return t.pending;
    if (project.id === "") return t.unclassified;
    const hint = hints.get(project.id);
    return hint === undefined ? project.name : t.withPath(project.name, hint);
  };
}

/** All project-bearing views share the same names for special groups and missing list entries. */
export function useProjectLookup(projects: readonly NamedProject[]) {
  const label = useProjectLabel(projects);
  const byId = new Map(projects.map((project) => [project.id, project]));
  return (id: string) => {
    const project = byId.get(id) ?? { id, name: id.split(/[/\\]/u).filter(Boolean).at(-1) ?? id };
    const name = label(project);
    return { id, name, label: name, color: project.color ?? null };
  };
}
