import { execFileSync, spawnSync } from "node:child_process";
import { parseArgs } from "node:util";
import { cargoEnv } from "./cargo.ts";
import { changes } from "./changes.ts";
import { plan } from "./plan.ts";

const { values } = parseArgs({
  options: {
    base: { type: "string", default: "origin/main" },
    full: { type: "boolean", default: false },
    plan: { type: "boolean", default: false },
  },
});

const env = cargoEnv();
const tools = JSON.stringify([
  execFileSync("rustc", ["-Vv"], { encoding: "utf8" }),
  env.npm_config_user_agent,
  env.RUSTFLAGS,
  env.RUSTC_WRAPPER,
  env.CARGO_BUILD_RUSTC_WRAPPER,
]);
const change = changes(values.base, values.full, tools);
const commands = plan(change.paths, change.base, values.full);
console.error(
  `Local checks from ${change.start} to working tree (${change.paths.length} paths), base ${values.base}`,
);
if (!commands.length) console.error("No new changes. Use --full to rerun all checks.");
if (!values.plan) change.begin();
env.BASE_REF = change.base;
for (const [command, ...args] of commands) {
  console.error(">", command, ...args);
  if (values.plan) continue;
  // pnpm ships as a standalone executable and as a Node script behind a Windows .cmd shim.
  let executable = command;
  if (command === "pnpm" && env.npm_execpath) {
    executable = env.npm_execpath;
    if (/\.[cm]?js$/i.test(executable)) {
      args.unshift(executable);
      executable = process.execPath;
    }
  }
  const result = spawnSync(executable, args, { stdio: "inherit", env });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
if (!values.plan && commands.length && !change.record()) {
  console.warn("No result saved. Commit the changes and rerun before pushing.");
}
