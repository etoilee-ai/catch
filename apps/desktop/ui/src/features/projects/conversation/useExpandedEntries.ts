import { useCallback, useMemo, useState } from "react";

/** Expanded entries stay stable while the projection receives new work. */
export function useExpandedEntries() {
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const toggle = useCallback((id: string, open: boolean) => {
    setExpanded((previous) => {
      if (previous.has(id) === open) return previous;
      const next = new Set(previous);
      if (open) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);
  return [expanded, toggle, setExpanded] as const;
}

/** An absent override follows the tool status. An explicit close must also survive a return. */
export function useToolDisclosures() {
  const [choices, setChoices] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const pinned = useMemo(
    () => new Set([...choices].filter(([, value]) => value).map(([key]) => key)),
    [choices],
  );
  const toggle = useCallback((id: string, open: boolean) => {
    setChoices((previous) => (previous.get(id) === open ? previous : new Map(previous).set(id, open)));
  }, []);
  return useMemo(
    () => ({ choices, pinned, toggle, restore: () => setChoices(choices) }),
    [choices, pinned, toggle],
  );
}
