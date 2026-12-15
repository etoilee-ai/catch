import { execFileSync } from "node:child_process";
import { dirname, relative, sep } from "node:path";

interface Package {
  name: string;
  manifest_path: string;
  dependencies: { name: string }[];
}

function workspace(): Package[] {
  const args = ["metadata", "--locked", "--no-deps", "--format-version", "1"];
  return JSON.parse(execFileSync("cargo", args, { encoding: "utf8" })).packages;
}

// Include consumers even through dev, optional and platform-specific dependency edges.
function affected(paths: string[], packages: Package[]): string[] | undefined {
  const names = new Set<string>();
  for (const path of paths) {
    const owner = packages.find((pkg) => {
      const dir = relative(process.cwd(), dirname(pkg.manifest_path)).split(sep).join("/");
      return path.startsWith(dir + "/");
    });
    if (!owner) return undefined;
    names.add(owner.name);
  }
  for (const name of names) {
    for (const pkg of packages) {
      if (pkg.dependencies.some((dep) => dep.name === name)) names.add(pkg.name);
    }
  }
  return [...names].sort();
}

const docs =
  /^(?:README\.md|(?:.*\/)?(?:AGENTS|CLAUDE)\.md|docs\/.+\.md|\.agents\/skills\/[^/]+\/SKILL\.md)$/;
const ui = /^apps\/desktop\/ui\/(?:src\/.+\.(?:tsx?|css)|tests\/.+\.tsx?|e2e-engine\/.+\.ts)$/;
const rust = /^(?:crates\/[^/]+|apps\/(?:cli|dev-server))\/(?:src|tests)\/.+\.rs$/;
const shared = /^(?:crates\/domain\/|apps\/desktop\/ui\/src\/(?:api\/|main\.tsx$)|docs\/ARCHITECTURE\.md$)/;

export function plan(paths: string[], base: string, full = false, metadata = workspace): string[][] {
  if (!paths.length && !full) return [];
  const sources = paths.filter((path) => rust.test(path));
  const scripts = paths.some((path) => path.startsWith("scripts/"));
  const desktop = paths.some((path) => ui.test(path));
  for (const path of paths) {
    if (shared.test(path)) full = true;
    if (docs.test(path) || rust.test(path) || ui.test(path)) continue;
    if (/^apps\/website\/(src|tests|public)\//.test(path)) continue;
    if (/^scripts\/.+\.(?:mjs|ts)$/.test(path)) continue;
    full = true;
  }

  const packages = !full && sources.length ? affected(sources, metadata()) : [];
  if (!packages) full = true;
  // Shared install inputs and unrecognized paths both select the full suite.
  const site = full || paths.some((path) => path.startsWith("apps/website/"));
  const checks = ["guidance", "lines", "agent-ids", "npm-pins", "adr"];
  if (sources.length) {
    checks.push(
      "unused-deps",
      "fmt",
      "query-reader",
      "cjk-literals",
      "test-hygiene",
      "migrations",
      "parse-versions",
    );
  }
  if (
    paths.includes("docs/TELEMETRY.md") ||
    packages?.some((name) => name === "catch-desktop" || name === "catch-telemetry")
  ) {
    checks.push("generated");
  }
  const xtask = ["cargo", "xtask", "check", "--base", base];
  if (!full) xtask.push(...checks.flatMap((name) => ["--only", name]));
  const commands = [xtask];
  if (!full && packages?.length) {
    const scope = packages.flatMap((name) => ["-p", name]);
    commands.push(["cargo", "clippy", "--locked", "--all-targets", ...scope, "--", "-D", "warnings"]);
    commands.push(["cargo", "nextest", "run", "--locked", ...scope]);
  }
  const styles = paths.filter((path) => ui.test(path)).every((path) => path.endsWith(".css"));
  if (full || scripts || (desktop && !styles) || site) commands.push(["pnpm", "lint"]);
  if (full || scripts || desktop || site) commands.push(["pnpm", "fmt:check"]);
  if (full || scripts) commands.push(["pnpm", "exec", "tsc", "-p", "scripts"]);
  const app = ["pnpm", "--filter", "@catch/desktop-ui"];
  if (full || (desktop && !styles)) commands.push([...app, "check"]);
  else {
    const tests = [];
    if (paths.includes("scripts/release-promotion/notes-data.ts")) tests.push("tests/ReleaseNotes.test.tsx");
    if (desktop) tests.push("tests/stylesheets.test.ts", "tests/tokens.test.ts", "tests/theme-fonts.test.ts");
    if (tests.length) commands.push([...app, "exec", "vitest", "run", ...tests]);
    if (desktop) commands.push([...app, "build"]);
  }
  if (site) commands.push(["pnpm", "--filter", "@catch/website", "check"]);
  return commands;
}
