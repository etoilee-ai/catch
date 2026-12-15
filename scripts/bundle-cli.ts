// Build the `catch` command into the app's resources (ADR-0015 §1): the same channel, target and
// profile as the app around it, named for its channel (§2). Run before `tauri build`, by the build
// hook in tauri.conf.json or, where the release signs it first, by the release scripts.
//
// Inputs come from the environment the build hook sees: CATCH_RELEASE_CHANNEL and CATCH_CARGO_TARGET
// (scripts/tauri.mjs sets them; the target lets the CLI share the app's compiled crates),
// TAURI_ENV_DEBUG (Tauri sets it) and the app's version (`cliVersion`).
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cliCommand, cliVersion, shipsCli, type Channel } from "./cli-command.ts";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const output = join(root, "apps/desktop/src-tauri/resources/bin");
const background = join(root, "apps/desktop/src-tauri/resources/background");
const { env } = process;
const macos =
  (env.CATCH_CARGO_TARGET ?? process.platform).includes("apple") ||
  (!env.CATCH_CARGO_TARGET && process.platform === "darwin");
const debug = env.TAURI_ENV_DEBUG === "true";
const channel = env.CATCH_RELEASE_CHANNEL as Channel;
if (!["dev", "nightly", "stable"].includes(channel))
  throw new Error("Set CATCH_RELEASE_CHANNEL, as pnpm tauri build does, to stage its channel's CLI");
const configured = JSON.parse(readFileSync(join(root, "apps/desktop/src-tauri/tauri.conf.json"), "utf8")) as {
  version: string;
};
const version = cliVersion(env, configured.version);

// Never carry a command from an earlier local build into a different package.
mkdirSync(output, { recursive: true });
for (const name of readdirSync(output))
  if (name !== ".gitkeep") rmSync(join(output, name), { recursive: true, force: true });

mkdirSync(background, { recursive: true });
for (const name of readdirSync(background))
  if (name !== ".gitkeep") rmSync(join(background, name), { recursive: true, force: true });

if (!shipsCli(channel) && !macos) {
  console.error(`The ${channel} package carries no CLI yet (ADR-0015 §5).`);
} else {
  const args = ["build", "--locked", "--package", "catch-cli"];
  if (shipsCli(channel)) args.push("--bin", "catch");
  if (macos) args.push("--bin", "catch-background-sync");
  if (!debug) args.push("--release");
  if (env.CATCH_CARGO_TARGET) args.push("--target", env.CATCH_CARGO_TARGET);
  // Cargo knows where it put the executable, whatever the target directory and platform.
  const messages = execFileSync("cargo", [...args, "--message-format=json-render-diagnostics"], {
    cwd: root,
    env: { ...env, CATCH_RELEASE_CHANNEL: channel, CATCH_RELEASE_VERSION: version },
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    stdio: ["ignore", "pipe", "inherit"],
  });
  const artifacts = messages
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { reason: string; target?: { name: string }; executable?: string });
  const binaries = [
    ...(shipsCli(channel) ? [{ name: "catch", directory: output, file: cliCommand(channel) }] : []),
    ...(macos
      ? [{ name: "catch-background-sync", directory: background, file: "catch-background-sync" }]
      : []),
  ];
  for (const binary of binaries) {
    const executable = artifacts.find(
      (message) => message.reason === "compiler-artifact" && message.target?.name === binary.name,
    )?.executable;
    if (!executable) throw new Error(`Cargo built no ${binary.name} executable`);
    const staged = join(binary.directory, binary.file + extname(executable));
    copyFileSync(executable, staged);
    chmodSync(staged, 0o755);
    // Resource executables are not signed by Tauri. Release packaging replaces this ad hoc
    // signature with its Developer ID before sealing the app.
    if (macos) execFileSync("codesign", ["--force", "--sign", "-", staged], { stdio: "inherit" });
    console.error(`Staged ${staged} (${channel} ${version})`);
  }
}
