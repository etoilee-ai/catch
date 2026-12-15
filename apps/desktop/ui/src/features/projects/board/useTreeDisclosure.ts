import { useDeferredValue, useState } from "react";

function toggle(keys: Set<string>, key: string) {
  const next = new Set(keys);
  if (!next.delete(key)) next.add(key);
  return next;
}

/** Keep the search text responsive while filtering the conversation tree. */
export function useTreeDisclosure() {
  const [typed, setTyped] = useState("");
  const query = useDeferredValue(typed.trim());
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const [unfolded, setUnfolded] = useState<Set<string>>(new Set());
  return {
    typed,
    query,
    closed,
    unfolded,
    setSearch: setTyped,
    clearSearch: () => setTyped(""),
    toggleProject: (id: string) => setClosed((previous) => toggle(previous, id)),
    toggleArtifacts: (key: string) => setUnfolded((previous) => toggle(previous, key)),
  };
}
