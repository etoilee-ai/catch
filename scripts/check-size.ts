// The size limits that need no build of the code under check: TypeScript function length and
// source file length. `pnpm check:size` and .githooks run this before a commit or merge so a limit
// is met while the change is written; CI still runs both checks in full.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { cargoEnv } from "./local-check/cargo.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
let failed = false;
const run = (command: string, args: string[], env = process.env) => {
  const result = spawnSync(command, args, { cwd: root, env, stdio: "inherit" });
  if (result.error) console.warn(`check-size: ${command} unavailable (${result.error.message}); skipped`);
  else failed ||= result.status !== 0;
};

if (existsSync(`${root}node_modules/oxlint`)) run(process.execPath, ["scripts/function-size/check.ts"]);
else console.warn("check-size: run pnpm install to check TypeScript function size");
run("cargo", ["xtask", "check", "--only", "lines"], cargoEnv());
process.exit(failed ? 1 : 0);
