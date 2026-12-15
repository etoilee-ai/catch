import { spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const START = "[catch:launch-notice:start]";
const END = "[catch:launch-notice:end]";
const BUNDLE_AGENTS = fileURLToPath(new URL("./bundle-agents.ts", import.meta.url));
const AGENTS_MISSING =
  "未能准备续聊所需的 Agent 适配器，原因见上方输出。Catch 仍会启动，历史可以浏览，" +
  "但「接着做」会提示找不到适配器。联网后运行 pnpm agents:bundle，再重新运行 pnpm dev。\n";

// Native chat starts the pinned adapters a release bundles, and a fresh checkout has none.
// The script skips what its receipts already verify. Failing to fetch them costs only native chat,
// so the window still opens for browsing.
export function prepareAgents({ script = BUNDLE_AGENTS, stderr = process.stderr } = {}) {
  const result = spawnSync(process.execPath, [script], { stdio: ["ignore", "inherit", "inherit"] });
  if (result.status === 0) return true;
  if (result.error) stderr.write(`${result.error.message}\n`);
  stderr.write(AGENTS_MISSING);
  return false;
}

// Only the desktop notice is deferred; build output and real failures keep streaming normally.
export function createNoticeRelay(write) {
  let buffer = "";
  let notice = "";
  let capturing = false;
  let passthrough = false;
  function line(text) {
    if (passthrough) write(text);
    else if (text.trimEnd() === START) capturing = true;
    else if (text.trimEnd() === END) capturing = false;
    else if (capturing) notice += text;
    else write(text);
    passthrough = false;
  }
  return {
    push(chunk) {
      buffer += chunk;
      let end;
      while ((end = buffer.indexOf("\n")) !== -1) {
        line(buffer.slice(0, end + 1));
        buffer = buffer.slice(end + 1);
      }
      const possibleStart = START.startsWith(buffer) || buffer === `${START}\r`;
      if (buffer && !capturing && (passthrough || !possibleStart)) {
        write(buffer);
        buffer = "";
        passthrough = true;
      }
    },
    finish() {
      if (buffer) line(buffer);
      if (notice) write(notice);
    },
  };
}

export async function runDev(
  args,
  {
    cliPath = require.resolve("@tauri-apps/cli/tauri.js"),
    env = process.env,
    stdout = process.stdout,
    stderr = process.stderr,
  } = {},
) {
  const relay = createNoticeRelay((text) => stderr.write(text));
  const child = spawn(process.execPath, [cliPath, ...args], {
    env: { ...env, CATCH_DEV_LAUNCH_NOTICE: "1" },
    stdio: ["inherit", "pipe", "pipe"],
  });
  child.stdout.on("data", (chunk) => stdout.write(chunk));
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", relay.push);
  const interrupt = () => child.kill("SIGINT");
  const terminate = () => child.kill("SIGTERM");
  process.once("SIGINT", interrupt);
  process.once("SIGTERM", terminate);
  try {
    // close waits for inherited output streams too, including the stopped Vite process.
    return await new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("close", (code, signal) => resolve({ code, signal }));
    });
  } finally {
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", terminate);
    relay.finish();
  }
}
