// @vitest-environment node
// A box read once and asserted at once is not retried: the layout can still be settling, and the
// flow fails on a slow runner (for example, the sample notice on WebKit). Browser flows wait for geometry
// with `expect.poll(() => locator.boundingBox())`.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const FLOWS = fileURLToPath(new URL("../e2e-engine", import.meta.url));

describe("browser flows", () => {
  it("poll a box instead of asserting one read once", () => {
    const once: string[] = [];
    for (const entry of readdirSync(FLOWS, { withFileTypes: true, recursive: true })) {
      if (!entry.isFile() || !entry.name.endsWith(".ts")) continue;
      const path = join(entry.parentPath, entry.name);
      const lines = readFileSync(path, "utf8").split("\n");
      lines.forEach((line, index) => {
        if (/expect\(await [^;]*\.boundingBox\(\)/.test(line)) {
          once.push(`${relative(FLOWS, path)}:${index + 1}`);
        }
      });
    }
    expect(once, "use expect.poll(() => locator.boundingBox())").toEqual([]);
  });
});
