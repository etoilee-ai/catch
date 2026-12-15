import { keepPreviousData, useQuery } from "@tanstack/react-query";

import { isConfirmedProject, useApi, type Project } from "../../api";
import { projectPurposesQuery } from "../../queries/projects";

/** Unconfirmed identities have no project purpose; read the other READMEs in one batch. */
export function useProjectPurposes(projects: Project[]) {
  const api = useApi();
  const ids = projects
    .filter((p) => isConfirmedProject(p) && p.purpose === null)
    .map((p) => p.id)
    .sort();
  return useQuery({ ...projectPurposesQuery(api, ids), placeholderData: keepPreviousData });
}
