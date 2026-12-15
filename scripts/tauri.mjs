import { spawnSync } from "node:child_process";
import { buildChannel } from "./build-channel.mjs";
import { prepareDevSigning } from "./dev-signing.ts";
import { prepareAgents, runDev } from "./dev-launch.mjs";

const [, , command, ...args] = process.argv;

// Tauri pipes the desktop process's output, so pass through the launching terminal's color choice.
if (
  command === "dev" &&
  process.stderr.isTTY &&
  process.env.NO_COLOR === undefined &&
  process.env.CLICOLOR !== "0" &&
  process.env.CLICOLOR_FORCE === undefined
) {
  process.env.CLICOLOR_FORCE = "1";
  process.env.FORCE_COLOR ??= "1";
}

if (command === "dev" && !args.includes("--help") && !args.includes("-h")) {
  const cargo = spawnSync("cargo", ["--version"], { stdio: ["ignore", "ignore", "inherit"] });

  if (cargo.error?.code === "ENOENT") {
    console.error(
      "找不到 Cargo（Rust 工具链）。请按 README.md 的「首次启动桌面端」安装 Rust，重新打开终端后再运行 pnpm tauri dev。",
    );
    process.exit(1);
  }

  if (cargo.status !== 0) {
    if (cargo.error) console.error(cargo.error.message);
    console.error("Cargo 无法运行。请按 README.md 的「首次启动桌面端」检查 cargo --version。");
    process.exit(cargo.status ?? 1);
  }

  // Before Cargo starts: tauri-build copies the adapters next to the debug binary.
  prepareAgents();
}

if (["dev", "build"].includes(command) && !args.includes("--help") && !args.includes("-h")) {
  const { channel, config } = buildChannel(command, args, process.env);
  process.env.CATCH_RELEASE_CHANNEL = channel;
  // The build hook stages the CLI (scripts/bundle-cli.ts) in the app's target directory, so it
  // reuses the crates the app compiles rather than building them all again.
  const target = cargoTarget();
  if (target) process.env.CATCH_CARGO_TARGET = target;
  else delete process.env.CATCH_CARGO_TARGET;
  // Release channels are signed by their workflows; a local Catch Dev package keeps one identity.
  if (command === "build" && channel === "dev" && process.platform === "darwin") {
    const macOS = prepareDevSigning();
    if (macOS) config.bundle = { macOS };
  }
  // Applied last so an updater config cannot accidentally select another application's identity.
  process.argv.push("--config", JSON.stringify(config));
  const separator = process.argv.indexOf("--");
  if (separator !== -1) process.argv.splice(separator, 0, ...process.argv.splice(-2));
}

if (command === "dev" && !args.includes("--help") && !args.includes("-h")) {
  const { code } = await runDev(process.argv.slice(2));
  process.exitCode = code ?? 1;
} else {
  await import("@tauri-apps/cli/tauri.js");
}

// Tauri's own options end at `--`; what follows goes to Cargo.
function cargoTarget() {
  const own = args.includes("--") ? args.slice(0, args.indexOf("--")) : args;
  for (const [index, arg] of own.entries()) {
    if (arg === "--target" || arg === "-t") return own[index + 1];
    if (arg.startsWith("--target=")) return arg.slice("--target=".length);
  }
}
