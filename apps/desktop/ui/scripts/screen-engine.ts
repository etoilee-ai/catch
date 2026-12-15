// The real engine the screens are taken on: each catch-dev-server fixture of
// fixtures/engine-preview with its own engine preview, started for the run and stopped after it.
import { spawn, type ChildProcess } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join, resolve as absolute } from "node:path";
import { fileURLToPath } from "node:url";

import { designMoment, devServerClient, type DevServerClient } from "../e2e-engine/dev-server.ts";
import type { ServerName } from "./screen-capture.ts";

const UI = fileURLToPath(new URL("..", import.meta.url));
const FIXTURES = fileURLToPath(new URL("../../../../fixtures/engine-preview/", import.meta.url));
// Vite's own entry run by Node, not the `pnpm` shim, which Windows starts only through a shell; Vite
// is then the server's process itself, which stops with it.
const VITE = join(dirname(createRequire(import.meta.url).resolve("vite/package.json")), "bin/vite.js");
const EXE = process.platform === "win32" ? ".exe" : "";

/** Each server's fixture, its port and the port of its preview; apart from the e2e-engine ones. */
const SERVERS: Record<ServerName, { fixture: string; port: number; preview: number }> = {
  design: { fixture: "design.json", port: 4282, preview: 4276 },
  content: { fixture: "content.json", port: 4283, preview: 4277 },
};

/**
 * The catch-dev-server the screens run: CATCH_DEV_SERVER as in e2e-engine, else the debug build.
 * Absolute, because a screen links to it from the server's home, where a relative path leads nowhere.
 */
export function devServerBinary() {
  const server = process.env.CATCH_DEV_SERVER;
  return server
    ? absolute(server)
    : fileURLToPath(new URL(`../../../../target/debug/catch-dev-server${EXE}`, import.meta.url));
}

export interface EngineScreens {
  host(name: ServerName): string;
  server(name: ServerName): DevServerClient;
  stop(): void;
}

/** Runs `command` to its end; Vite and cargo report their own output. */
function run(command: string, args: string[], what: string) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, { cwd: UI, stdio: "inherit" });
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`${what} failed`))));
  });
}

async function waitFor(url: string, what: string, child: ChildProcess) {
  const deadline = Date.now() + 600_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`${what} exited with ${child.exitCode}`);
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      // Not listening yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`${what} did not answer ${url}`);
}

/** Starts the servers `names` need, after the builds; CATCH_DEV_SERVER as in e2e-engine. */
export async function startEngineScreens(names: ServerName[]): Promise<EngineScreens> {
  const children: ChildProcess[] = [];
  // Every server is a direct child, which stops also when the run is interrupted.
  const stop = () => children.splice(0).forEach((child) => child.kill());
  process.once("exit", stop);
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => {
      stop();
      process.exit(1);
    });
  }
  try {
    const server = process.env.CATCH_DEV_SERVER;
    // Both builds end before a failure is reported, so neither is left writing after the run.
    const builds = await Promise.allSettled([
      server
        ? undefined
        : run("cargo", ["build", "--quiet", "--locked", "-p", "catch-dev-server"], "cargo build"),
      run(process.execPath, [VITE, "build", "--mode", "engine"], "vite build --mode engine"),
    ]);
    const failed = builds.find((build) => build.status === "rejected");
    if (failed) throw failed.reason;
    const binary = devServerBinary();
    const ready = names.flatMap((name) => {
      const { fixture, port, preview } = SERVERS[name];
      const args = ["--fixture", `${FIXTURES}${fixture}`, "--port", String(port), "--now", designMoment];
      const engine = spawn(binary, args, { stdio: ["ignore", "ignore", "inherit"] });
      const vite = spawn(process.execPath, [VITE, "preview", "--mode", "engine", "--port", String(preview)], {
        cwd: UI,
        env: { ...process.env, CATCH_ENGINE_PORT: String(port) },
        stdio: "ignore",
      });
      children.push(engine, vite);
      return [
        waitFor(`http://127.0.0.1:${port}/ready`, `catch-dev-server ${fixture}`, engine),
        waitFor(`http://localhost:${preview}/`, `the ${name} engine preview`, vite),
      ];
    });
    await Promise.all(ready);
  } catch (error) {
    stop();
    throw error;
  }
  return {
    host: (name) => `http://localhost:${SERVERS[name].preview}`,
    server: (name) => devServerClient(SERVERS[name].port),
    stop,
  };
}
