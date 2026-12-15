// @vitest-environment node
/// <reference types="vite/client" />
// Every query key is built in src/queries, so one place shows what each key holds and which
// prefixes an invalidation reaches: a key written as an array elsewhere could miss an
// invalidation, or catch one meant for another query, without any type error.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  ScriptKind,
  ScriptTarget,
  createSourceFile,
  forEachChild,
  isArrayLiteralExpression,
  isArrowFunction,
  isAsExpression,
  isBlock,
  isCallExpression,
  isElementAccessExpression,
  isIdentifier,
  isImportDeclaration,
  isNamedImports,
  isNonNullExpression,
  isObjectLiteralExpression,
  isParenthesizedExpression,
  isPropertyAccessExpression,
  isPropertyAssignment,
  isShorthandPropertyAssignment,
  isSatisfiesExpression,
  isSpreadElement,
  isStringLiteral,
  isVariableDeclaration,
  isVariableStatement,
  type Expression,
  type Node,
} from "typescript";
import { describe, expect, it } from "vitest";

import { OTHER_REFRESH_TRIGGERS, STALE_AFTER } from "../src/queries/changes";

const SRC = fileURLToPath(new URL("../src", import.meta.url));
const QUERIES = "queries";

const HOW =
  "Build the key with a factory from src/queries and import it; a new query gets its key and " +
  "queryOptions there (see apps/desktop/ui/.dependency-cruiser.cjs, queries-read-only-through-api).";

/** QueryClient methods whose first argument is a single query's key. */
const KEY_METHODS = new Set([
  "getQueryData",
  "setQueryData",
  "getQueryState",
  "getQueryDefaults",
  "setQueryDefaults",
]);
const FILTER_METHODS = new Set(["invalidateQueries", "refetchQueries", "resetQueries"]);

function unwrap(expression: Expression): Expression {
  let node = expression;
  while (
    isParenthesizedExpression(node) ||
    isAsExpression(node) ||
    isSatisfiesExpression(node) ||
    isNonNullExpression(node)
  ) {
    node = node.expression;
  }
  return node;
}

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.tsx?$/.test(entry.name) ? [relative(SRC, path).replaceAll("\\", "/")] : [];
  });
}

/** Whether a module specifier of `file` names a module under src/queries. */
function isQueriesModule(file: string, specifier: string): boolean {
  if (!specifier.startsWith(".")) return false;
  const target = relative(SRC, resolve(dirname(join(SRC, file)), specifier)).replaceAll("\\", "/");
  return target === QUERIES || target.startsWith(`${QUERIES}/`);
}

/** The places in `source` (a file at `file` below src) that write a query key of their own. */
function ownKeys(file: string, source: string): string[] {
  const tree = createSourceFile(file, source, ScriptTarget.Latest, true, ScriptKind.TSX);
  const imported = new Set<string>();
  const declared = new Map<string, Expression[]>();
  const collect = (node: Node) => {
    if (isImportDeclaration(node) && isStringLiteral(node.moduleSpecifier)) {
      const bindings = node.importClause?.namedBindings;
      if (isQueriesModule(file, node.moduleSpecifier.text) && bindings && isNamedImports(bindings)) {
        for (const element of bindings.elements) imported.add(element.name.text);
      }
    }
    if (isVariableDeclaration(node) && isIdentifier(node.name) && node.initializer) {
      declared.set(node.name.text, [...(declared.get(node.name.text) ?? []), node.initializer]);
    }
    forEachChild(node, collect);
  };
  collect(tree);

  // A key comes from src/queries when it is, or is read from, a name imported from there, or a
  // local variable every declaration of which holds such a key.
  const fromQueries = (expression: Expression, seen: Set<string>): boolean => {
    const node = unwrap(expression);
    if (isCallExpression(node) || isPropertyAccessExpression(node) || isElementAccessExpression(node)) {
      return fromQueries(node.expression, seen);
    }
    if (!isIdentifier(node)) return false;
    if (imported.has(node.text)) return true;
    const initializers = declared.get(node.text);
    if (initializers === undefined || seen.has(node.text)) return false;
    const next = new Set(seen).add(node.text);
    return initializers.every((initializer) => fromQueries(initializer, next));
  };

  const hasQueryKey = (expression: Expression, seen: Set<string>): boolean => {
    const node = unwrap(expression);
    if (isObjectLiteralExpression(node)) {
      return node.properties.some(
        (property) =>
          (isPropertyAssignment(property) || isShorthandPropertyAssignment(property)) &&
          property.name.getText().replace(/^['"]|['"]$/g, "") === "queryKey",
      );
    }
    if (isIdentifier(node) && !seen.has(node.text)) {
      const initializers = declared.get(node.text);
      if (initializers !== undefined) {
        return initializers.every((value) => hasQueryKey(value, new Set(seen).add(node.text)));
      }
    }
    return isCallExpression(node) && fromQueries(node, new Set());
  };

  const found: string[] = [];
  const report = (node: Node) => {
    const { line } = tree.getLineAndCharacterOfPosition(node.getStart());
    found.push(`${file}:${line + 1}: ${node.getText().split("\n")[0]}`);
  };
  const check = (node: Node, value: Expression) => {
    if (!fromQueries(value, new Set())) report(node);
  };
  const visit = (node: Node) => {
    if (
      isPropertyAssignment(node) &&
      (node.name.getText() === "queryKey" || (isStringLiteral(node.name) && node.name.text === "queryKey"))
    ) {
      check(node, node.initializer);
    }
    if (isShorthandPropertyAssignment(node) && node.name.text === "queryKey") check(node, node.name);
    if (
      isCallExpression(node) &&
      isPropertyAccessExpression(node.expression) &&
      KEY_METHODS.has(node.expression.name.text) &&
      node.arguments[0] !== undefined
    ) {
      check(node, node.arguments[0]);
    }
    if (isCallExpression(node) && isPropertyAccessExpression(node.expression)) {
      const filters = node.arguments[0];
      if (FILTER_METHODS.has(node.expression.name.text) && (!filters || !hasQueryKey(filters, new Set()))) {
        report(node);
      }
    }
    forEachChild(node, visit);
  };
  visit(tree);
  return found;
}

/** Each key factory starts with a fixed string, inline or through a local prefix constant. */
function prefixes(file: string, source: string): string[] {
  const tree = createSourceFile(file, source, ScriptTarget.Latest, true, ScriptKind.TS);
  const declarations = new Map<string, Expression>();
  for (const statement of tree.statements) {
    if (!isVariableStatement(statement)) continue;
    for (const { name, initializer } of statement.declarationList.declarations) {
      if (isIdentifier(name) && initializer) declarations.set(name.text, initializer);
    }
  }
  const rootOf = (expression: Expression, seen: Set<string>): string | undefined => {
    const node = unwrap(expression);
    if (isArrowFunction(node) && !isBlock(node.body)) return rootOf(node.body, seen);
    if (isIdentifier(node) && !seen.has(node.text)) {
      const value = declarations.get(node.text);
      return value && rootOf(value, new Set(seen).add(node.text));
    }
    if (!isArrayLiteralExpression(node)) return undefined;
    const first = node.elements[0];
    if (first && isStringLiteral(first)) return first.text;
    if (first && isSpreadElement(first)) return rootOf(first.expression, seen);
    return undefined;
  };
  const roots = new Set<string>();
  for (const [name, declaration] of declarations) {
    if (!name.endsWith("Keys")) continue;
    const factory = unwrap(declaration);
    if (!isObjectLiteralExpression(factory)) throw new Error(`${file}: ${name} must declare its keys`);
    for (const key of factory.properties) {
      const root = isPropertyAssignment(key) && rootOf(key.initializer, new Set());
      if (!root) throw new Error(`${file}: declare a fixed query prefix for ${key.getText()}`);
      roots.add(root);
    }
  }
  return [...roots];
}

describe("query keys", () => {
  it("are built only in src/queries", () => {
    const found = sources(SRC)
      .filter((file) => !file.startsWith(`${QUERIES}/`))
      .flatMap((file) => ownKeys(file, readFileSync(join(SRC, file), "utf8")));
    expect(found, `${found.join("\n")}\n\n${HOW}`).toEqual([]);
  });

  it("records what keeps every query prefix fresh", () => {
    const used = sources(SRC)
      .filter((file) => file.startsWith(`${QUERIES}/`))
      .flatMap((file) => prefixes(file, readFileSync(join(SRC, file), "utf8")));
    const registered = [...STALE_AFTER, ...OTHER_REFRESH_TRIGGERS].map(([key]) => key[0]);
    expect(registered.sort()).toEqual([...new Set(used)].sort());
    for (const [, reason] of OTHER_REFRESH_TRIGGERS) expect(reason.trim()).not.toBe("");
  });

  it("catch a key written elsewhere, directly or through a variable", () => {
    const file = "features/home/Example.tsx";
    const header = 'import { projectKeys, projectsQuery } from "../../queries/projects";\n';
    const refused = [
      'useQuery({ queryKey: ["projects"], queryFn: () => api.listProjects() });',
      'client.invalidateQueries({ queryKey: [...projectKeys.list, "x"] });',
      'const key = ["projects"] as const;\nclient.getQueryData(key);',
      'const queryKey = ["projects"];\nuseQuery({ queryKey, queryFn });',
      'client.setQueryData(["first-run"], true);',
      'import { projectKeys as other } from "../projects/keys";\nclient.invalidateQueries({ queryKey: other.list });',
      "client.invalidateQueries();",
      'client.resetQueries({ type: "active" });',
      "const filters = { predicate: () => true };\nclient.refetchQueries(filters);",
    ];
    for (const sample of refused) expect(ownKeys(file, header + sample), `${sample}`).toHaveLength(1);
    const allowed = [
      "useQuery(projectsQuery(api));",
      "client.invalidateQueries({ queryKey: projectKeys.list });",
      "const filters = { queryKey: projectKeys.list };\nclient.resetQueries(filters);",
      "client.refetchQueries(projectsQuery(api));",
      "const key = projectKeys.overview(id);\nclient.getQueryData(key);",
      "const options = projectsQuery(api);\nclient.setQueryData(options.queryKey, []);",
    ];
    for (const sample of allowed) expect(ownKeys(file, header + sample), `${sample}`).toEqual([]);
  });
});
