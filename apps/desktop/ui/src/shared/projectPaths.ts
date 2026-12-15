interface NamedProject {
  id: string;
  name: string;
}

const isWindowsPath = (path: string) => /^(?:[a-z]:[/\\]|\\\\)/iu.test(path);
const pathParts = (path: string) => path.split(isWindowsPath(path) ? /[/\\]/u : "/").filter(Boolean);

/** Add only enough directory components to distinguish projects with the same display name. */
export function projectPathHints(projects: readonly NamedProject[]): Map<string, string> {
  const names = new Map<string, Map<string, string[]>>();
  for (const { id, name } of projects) {
    if (id === "") continue;
    const parts = pathParts(id);
    if (parts.at(-1) === name) parts.pop();
    const group = names.get(name) ?? new Map<string, string[]>();
    group.set(id, parts);
    names.set(name, group);
  }

  const hints = new Map<string, string>();
  for (const group of names.values()) {
    if (group.size < 2) continue;
    const suffixCounts = new Map<string, number>();
    const suffixes = (parts: string[]) => parts.map((_, i) => parts.slice(-i - 1).join("/"));
    for (const parts of group.values()) {
      for (const suffix of suffixes(parts)) suffixCounts.set(suffix, (suffixCounts.get(suffix) ?? 0) + 1);
    }
    for (const [id, parts] of group) {
      const unique = suffixes(parts).find((suffix) => suffixCounts.get(suffix) === 1);
      hints.set(id, unique === undefined ? id : isWindowsPath(id) ? unique.replaceAll("/", "\\") : unique);
    }
  }
  return hints;
}
