import { useQuery } from "@tanstack/react-query";

import { useApi } from "../api";
import { chatRuntimesQuery } from "../queries/chat";

export function useChatRuntimes() {
  const api = useApi();
  return useQuery(chatRuntimesQuery(api));
}
