// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, it } from "vitest";

const SRC = fileURLToPath(new URL("../src", import.meta.url));

function stylesheets(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    return entry.isDirectory() ? stylesheets(path) : path.endsWith(".css") ? [path] : [];
  });
}

it("uses typography variables defined by the theme", () => {
  const theme = ["theme.css", "theme-light.css"]
    .map((name) => readFileSync(join(SRC, "shared", name), "utf8"))
    .join("\n");
  const defined = new Set([...theme.matchAll(/(--text-[\w-]+)\s*:/g)].map((match) => match[1]));
  const missing = stylesheets(SRC).flatMap((path) =>
    [...readFileSync(path, "utf8").matchAll(/var\((--text-[\w-]+)/g)]
      .filter((match) => !defined.has(match[1]))
      .map((match) => `${relative(SRC, path)}: ${match[1]}`),
  );

  expect(missing, "Use a typography variable from src/shared/theme.css (docs/design/v1)").toEqual([]);
});
