// @vitest-environment node
// What a region shows while a read has not answered, before the first sync, after a failure the
// page's sync recovery explains, or after a failure of its own is decided once (apps/desktop/AGENTS.md):
// `useReadState` and `useReadView` in src/widgets. A page that checks `isNoDataYet` or "failed with
// nothing read" itself drifts from the others, as 要处理 did on two pages.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("../src", import.meta.url));
/** The API's own check, and the one place that applies it to a read. */
const OWNERS = /^(api\/|widgets\/readState\.ts$)/;
const HAND_WRITTEN = [
  /\bisNoDataYet\(/g,
  /\.isError &&[^;\n]*=== undefined/g,
  /\.data === undefined &&[^;\n]*\.isError/g,
];

/**
 * Reads that still decide their state by hand, with how many checks, because they combine reads or
 * keep a failure beside data already read. Each count only shrinks.
 */
const ALLOWED: Record<string, number> = {
  // The sources' health keeps a failed refresh beside the sources last read.
  "app/agentsState.ts": 1,
  // The activity chart is unknown until both the activity and the agents are read.
  "features/home/HomePage.tsx": 2,
  // The page waits for the place it opens on, and a sync that missed sources explains its empty list.
  "features/projects/ProjectsPage.tsx": 2,
  // The conversation tree reads the list and, while the user searches, the search.
  "features/projects/board/ProjectsBoard.tsx": 1,
  // A page says the folder list could not be read in its own words, beside what it shows.
  "widgets/FolderAccess.tsx": 1,
};

function counts(): Record<string, number> {
  const found: Record<string, number> = {};
  for (const entry of readdirSync(SRC, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile() || !/\.tsx?$/.test(entry.name)) continue;
    const path = relative(SRC, join(entry.parentPath, entry.name)).replaceAll("\\", "/");
    if (OWNERS.test(path)) continue;
    const text = readFileSync(join(SRC, path), "utf8");
    const count = HAND_WRITTEN.reduce((sum, pattern) => sum + (text.match(pattern)?.length ?? 0), 0);
    if (count > 0) found[path] = count;
  }
  return found;
}

describe("read states", () => {
  it("are decided by useReadState or useReadView, apart from the reads listed with a reason", () => {
    const found = counts();
    for (const [path, count] of Object.entries(found)) {
      expect(
        count,
        `${path} checks a read's state by hand; use useReadState or useReadView (src/widgets)`,
      ).toBeLessThanOrEqual(ALLOWED[path] ?? 0);
    }
    for (const [path, allowed] of Object.entries(ALLOWED)) {
      expect(found[path] ?? 0, `${path} has fewer hand-written checks; lower its entry`).toBe(allowed);
    }
  });
});
