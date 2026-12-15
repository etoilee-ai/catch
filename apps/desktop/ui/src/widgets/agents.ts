import { useQuery } from "@tanstack/react-query";

import { useApi, type Agent } from "../api";
import { agentsQuery } from "../queries/app";

export function useAgents() {
  const api = useApi();
  return useQuery(agentsQuery(api));
}

/** Display name of an agent id, as its adapter reports it. */
export function useAgentName(): (id: string) => string {
  const agents = useAgents().data ?? [];
  return (id) => agents.find((agent) => agent.id === id)?.name ?? id;
}

/**
 * What an agent's adapter reports about it, such as its official setup pages; `undefined` until the
 * list has loaded, or when this build does not include the agent.
 */
export function useAgent(id: string): Agent | undefined {
  return useAgents().data?.find((agent) => agent.id === id);
}
