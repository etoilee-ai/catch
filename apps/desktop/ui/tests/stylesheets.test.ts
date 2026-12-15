// @vitest-environment node
// Every stylesheet the app imports lands in one global cascade, in an order that depends on how the
// bundle is put together. A class whose own rule is written in two stylesheets therefore looks the
// way whichever comes later says, and moving an import elsewhere changes it.
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { parse } from "postcss";
import selectors from "postcss-selector-parser";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("../src", import.meta.url));

/** Every stylesheet below `dir`, by its path below src with forward slashes, and its text. */
function stylesheets(dir: string): Record<string, string> {
  return Object.fromEntries(
    readdirSync(dir, { withFileTypes: true, recursive: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith(".css"))
      .map((entry) => {
        const path = join(entry.parentPath, entry.name);
        return [relative(SRC, path).replaceAll("\\", "/"), readFileSync(path, "utf8")];
      }),
  );
}

/** The classes a stylesheet writes a rule for on their own (`.name`, not `.parent .name` or `.name:hover`). */
function ownRules(css: string): Set<string> {
  const found = new Set<string>();
  parse(css).walkRules((rule) => {
    for (const selector of rule.selectors) {
      const match = /^\.([\w-]+)$/.exec(selector.trim());
      if (match?.[1] !== undefined) found.add(match[1]);
    }
  });
  return found;
}

/** Each class whose own rule is written in more than one stylesheet, with those stylesheets. */
function sharedClasses(sheets: Record<string, string>): string[] {
  const owners = new Map<string, string[]>();
  for (const [file, css] of Object.entries(sheets)) {
    for (const name of ownRules(css)) owners.set(name, [...(owners.get(name) ?? []), file]);
  }
  return [...owners]
    .filter(([, files]) => files.length > 1)
    .map(([name, files]) => `.${name}: ${files.join(", ")}`);
}

/** Each class mentioned outside the stylesheet that defines its base rule. */
function outsideReferences(sheets: Record<string, string>): string[] {
  const owners = new Map<string, string>();
  for (const [file, css] of Object.entries(sheets)) {
    for (const name of ownRules(css)) owners.set(name, file);
  }
  const references = new Set<string>();
  for (const [file, css] of Object.entries(sheets)) {
    parse(css).walkRules((rule) => {
      selectors((root) => {
        root.walkClasses(({ value }) => {
          const owner = owners.get(value);
          if (owner !== undefined && owner !== file) references.add(`${file} uses .${value} from ${owner}`);
        });
      }).processSync(rule.selector);
    });
  }
  return [...references].sort();
}

const EXCEPTIONS = new URL("./stylesheets-exceptions.json", import.meta.url);
const EXCEPTIONS_PATH = "apps/desktop/ui/tests/stylesheets-exceptions.json";

function git(args: string[]): string {
  return execFileSync("git", args, {
    cwd: fileURLToPath(new URL("../../../..", import.meta.url)),
    encoding: "utf8",
  }).trim();
}

function earlierExceptions(): string[] | undefined {
  const base = process.env.BASE_REF;
  if (!base) return undefined;
  const revision = git(["rev-parse", "--verify", "--end-of-options", `${base}^{commit}`]);
  // The base of the PR that introduces this check does not have the baseline file yet.
  if (!git(["ls-tree", "--name-only", revision, "--", EXCEPTIONS_PATH])) return undefined;
  return JSON.parse(git(["show", `${revision}:${EXCEPTIONS_PATH}`])) as string[];
}

const HOW =
  "Give each class one stylesheet that defines it, next to the component that renders it. Rename one " +
  "of them when two components chose the same name, or style a variant through an attribute or a " +
  "parent selector in the owner's stylesheet.";

describe("stylesheets", () => {
  it("finds a class two stylesheets define, and only that", () => {
    expect(
      sharedClasses({
        "a.css": ".row { gap: 0; } .row:hover { color: inherit; } .list .item { margin: 0; }",
        "b.css": ".row, .cell { gap: 0; } .item:focus { outline: none; } .list { padding: 0; }",
        "c.css": "@media (min-width: 1px) { .cell { gap: 0; } }",
      }),
    ).toEqual([".row: a.css, b.css", ".cell: b.css, c.css"]);
  });

  it("finds another sheet's class in compound selectors and ignores attribute values", () => {
    expect(
      outsideReferences({
        "a.css": ".button { color: blue; } .detail { color: black; }",
        "b.css": '.card:is(.button, :not(.detail)) [data-note=".unknown"] { color: red; }',
        "c.css": ".unknown { color: black; }",
      }),
    ).toEqual(["b.css uses .button from a.css", "b.css uses .detail from a.css"]);
  });

  it("keeps references to another sheet's classes within the legacy exceptions", () => {
    const current = JSON.parse(readFileSync(EXCEPTIONS, "utf8")) as string[];
    expect(outsideReferences(stylesheets(SRC))).toEqual(current);
    const earlier = earlierExceptions() ?? current;
    expect(current.filter((entry) => !earlier.includes(entry))).toEqual([]);
  });

  it("defines each class's own rule in one stylesheet", () => {
    const sheets = stylesheets(SRC);
    expect(Object.keys(sheets)).toContain("shared/theme.css");
    const found = sharedClasses(sheets);
    expect(found, `${found.join("\n")}\n\n${HOW}`).toEqual([]);
  });
});
