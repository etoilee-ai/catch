// @vitest-environment node
// Catch speaks Chinese and English (apps/desktop/AGENTS.md): every word the UI shows comes from a
// module's `defineMessages` table, which the types hold to the same keys in both languages. A
// sentence written straight into a component shows in one language whatever the user chose, and
// nothing else would notice.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import ts from "typescript";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("../src", import.meta.url));
// The ranges of xtask/src/cjk_literals.rs: Chinese punctuation such as 、 and ： included.
const CJK =
  /[\u3000-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uffef\u{20000}-\u{2fa1f}]/u;
const LETTERS = /\p{L}/u;
/** Attributes whose value the user reads or a screen reader speaks. */
const READ_ATTRIBUTES = new Set(["aria-label", "aria-description", "title", "placeholder", "alt"]);

/**
 * Modules that write Chinese outside a message table, with how many literals, because they choose
 * between the languages themselves: dates and times laid out as the design writes them, which
 * `Intl` cannot, and the project colours' one-character names. Each count only shrinks.
 */
const CHINESE_BY_LOCALE: Record<string, number> = {
  "app/messages.ts": 2,
  "features/home/spans.ts": 14,
  "features/projects/board/timeline.ts": 1,
  "features/prompts/when.ts": 2,
  "features/settings/projectMessages.ts": 8,
  "lib/format.ts": 8,
};

/** Every TypeScript module of the app below src, by its path below src, without the browser mocks. */
function modules(): [string, string][] {
  return (
    readdirSync(SRC, { withFileTypes: true, recursive: true })
      .filter((entry) => entry.isFile() && /\.tsx?$/.test(entry.name) && !entry.name.endsWith(".d.ts"))
      .map((entry) => relative(SRC, join(entry.parentPath, entry.name)).replaceAll("\\", "/"))
      // The in-memory API and its dev entry never reach a release build (vite.config.ts).
      .filter((path) => !/^api\/mock[^/]*\.ts$/.test(path) && path !== "api/dev.ts")
      .map((path) => [path, readFileSync(join(SRC, path), "utf8")])
  );
}

function insideDefineMessages(node: ts.Node): boolean {
  for (let at = node.parent; at !== undefined; at = at.parent) {
    if (
      ts.isCallExpression(at) &&
      ts.isIdentifier(at.expression) &&
      at.expression.text === "defineMessages"
    ) {
      return true;
    }
  }
  return false;
}

function isText(node: ts.Node): node is ts.LiteralLikeNode {
  return (
    ts.isStringLiteral(node) ||
    ts.isNoSubstitutionTemplateLiteral(node) ||
    ts.isTemplateHead(node) ||
    ts.isTemplateMiddle(node) ||
    ts.isTemplateTail(node) ||
    ts.isJsxText(node)
  );
}

/** A string written as an element's text or as an attribute the user reads, not from a table. */
function literalInJsx(node: ts.Node, file: ts.SourceFile): string | null {
  if (ts.isJsxText(node)) return LETTERS.test(node.text) ? node.text : null;
  if (
    ts.isJsxExpression(node) &&
    (ts.isJsxElement(node.parent) || ts.isJsxFragment(node.parent)) &&
    node.expression !== undefined
  ) {
    const value = node.expression;
    return ts.isStringLiteralLike(value) && LETTERS.test(value.text) ? value.text : null;
  }
  if (ts.isJsxAttribute(node) && READ_ATTRIBUTES.has(node.name.getText(file))) {
    const value = node.initializer;
    const text =
      value === undefined
        ? undefined
        : ts.isStringLiteral(value)
          ? value
          : ts.isJsxExpression(value) &&
              value.expression !== undefined &&
              ts.isStringLiteralLike(value.expression)
            ? value.expression
            : undefined;
    return text !== undefined && LETTERS.test(text.text) ? `${node.name.getText(file)}="${text.text}"` : null;
  }
  return null;
}

/** Where a module writes words outside a message table: Chinese anywhere, and any text in JSX. */
function literals(path: string, source: string): { chinese: string[]; jsx: string[] } {
  // In a .ts module `<T>(value: T) => value` is a generic arrow, not an element.
  const kind = path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, kind);
  const at = (node: ts.Node, words: string) =>
    `${path}:${file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1}: ${words.trim().slice(0, 60)}`;
  const chinese: string[] = [];
  const jsx: string[] = [];
  const visit = (node: ts.Node) => {
    if (isText(node) && CJK.test(node.text) && !insideDefineMessages(node)) chinese.push(at(node, node.text));
    const written = literalInJsx(node, file);
    if (written !== null) jsx.push(at(node, written));
    ts.forEachChild(node, visit);
  };
  visit(file);
  return { chinese, jsx };
}

describe("words the UI shows", () => {
  const found = modules().map(([path, source]) => ({ path, ...literals(path, source) }));

  it("come from message tables, not text written into components", () => {
    expect(found.flatMap((module) => module.jsx)).toEqual([]);
  });

  it("are Chinese only in message tables and in the modules that choose a language themselves", () => {
    const outside = found.filter((module) => !(module.path in CHINESE_BY_LOCALE));
    expect(outside.flatMap((module) => module.chinese)).toEqual([]);
  });

  it("keep the modules that choose a language themselves from growing", () => {
    const counts = Object.fromEntries(
      found
        .filter((module) => module.path in CHINESE_BY_LOCALE)
        .map((module) => [module.path, module.chinese.length]),
    );
    // A lower count is lowered here, so the exception cannot grow back unnoticed.
    expect(counts).toEqual(CHINESE_BY_LOCALE);
  });
});

describe("the check itself", () => {
  it("finds text written into components and Chinese outside a table", () => {
    const source = [
      'const t = defineMessages({ retry: "重试" }, { retry: "Retry" });',
      'const later = "稍后";',
      'const view = <button aria-label="Close" title={"关闭"}>Retry {t.retry}</button>;',
      "const fine = <span aria-label={t.retry}>{t.retry}</span>;",
      'const bare = <>{"Retry"}</>;',
      'const joined = names.join("、");',
    ].join("\n");
    const { chinese, jsx } = literals("probe.tsx", source);
    expect(chinese).toEqual(["probe.tsx:2: 稍后", "probe.tsx:3: 关闭", "probe.tsx:6: 、"]);
    expect(jsx).toEqual([
      'probe.tsx:3: aria-label="Close"',
      'probe.tsx:3: title="关闭"',
      "probe.tsx:3: Retry",
      "probe.tsx:5: Retry",
    ]);
  });

  it("reads a .ts module as TypeScript, where a generic arrow is no element", () => {
    expect(literals("probe.ts", "const same = <T>(value: T) => value;")).toEqual({ chinese: [], jsx: [] });
  });
});
