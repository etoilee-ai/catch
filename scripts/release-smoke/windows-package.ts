// Install and inspect an NSIS package. The installer writes the current user's uninstall and
// install-location keys, so this runs only on an ephemeral GitHub-hosted Windows runner.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Fixture } from "./fixtures.ts";
import { productName, type Channel } from "./package.ts";
import { version } from "./previous.ts";

export function hostedWindows() {
  const system = process.env.SystemRoot;
  const runnerTemp = process.env.RUNNER_TEMP;
  assert.ok(
    process.platform === "win32" &&
      process.env.GITHUB_ACTIONS === "true" &&
      process.env.CATCH_SMOKE_RUNNER_ENVIRONMENT === "github-hosted" &&
      system &&
      runnerTemp,
    "Windows package checks install Catch on an ephemeral GitHub-hosted Windows runner",
  );
  return {
    system,
    runnerTemp,
    powershell: join(system, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
  };
}

function powershell(shell: string, command: string, env: Record<string, string>) {
  return execFileSync(shell, ["-NoProfile", "-NonInteractive", "-Command", command], {
    env: { ...process.env, ...env },
    timeout: 120_000,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  });
}

/**
 * Runs the installer silently into `directory`. Without a directory it runs as the in-app updater
 * does (`/UPDATE`): it installs over the location recorded by the installed version of the same
 * product.
 */
export function installNsis(shell: string, installer: string, directory?: string) {
  // NSIS requires the last /D argument verbatim, including spaces in its path. Start-Process joins
  // ArgumentList into the exact command line passed to the installer.
  const args = directory ? "@('/S', ('/D=' + $env:CATCH_SMOKE_INSTALL_DIR))" : "@('/S', '/UPDATE')";
  powershell(
    shell,
    "$ErrorActionPreference = 'Stop'; " +
      `$installer = Start-Process -FilePath $env:CATCH_SMOKE_INSTALLER -ArgumentList ${args} -Wait -PassThru; ` +
      "exit $installer.ExitCode",
    { CATCH_SMOKE_INSTALLER: installer, ...(directory ? { CATCH_SMOKE_INSTALL_DIR: directory } : {}) },
  );
}

/** The COFF machine of a Windows executable, from its PE header. */
function machine(executable: string) {
  const header = Buffer.alloc(4096);
  const file = openSync(executable, "r");
  try {
    readSync(file, header, 0, header.length, 0);
  } finally {
    closeSync(file);
  }
  const pe = header.readUInt32LE(0x3c);
  assert.ok(pe + 6 <= header.length && header.toString("latin1", pe, pe + 4) === "PE\0\0", "Not a PE file");
  return header.readUInt16LE(pe + 4);
}

/** Checks the installed app's channel, version and architecture, and returns its executable. */
export function inspectInstallation(shell: string, directory: string, channel: Channel, expected: string) {
  const executable = join(directory, "catch-desktop.exe");
  assert.ok(statSync(executable).isFile(), "The installer must install the desktop app");
  assert.ok(!existsSync(join(directory, "export-bindings.exe")), "The bindings exporter must not ship");
  assert.equal(process.arch, "x64", "Windows packages are built for x86_64 only");
  assert.equal(machine(executable), 0x8664, "The package cannot run on this native architecture");
  // Tauri writes the configured product name and version into the executable's version resource.
  const info = JSON.parse(
    powershell(
      shell,
      "(Get-Item -LiteralPath $env:CATCH_SMOKE_EXECUTABLE).VersionInfo | " +
        "Select-Object ProductName, ProductVersion | ConvertTo-Json -Compress",
      { CATCH_SMOKE_EXECUTABLE: executable },
    ),
  ) as { ProductName?: unknown; ProductVersion?: unknown };
  assert.equal(info.ProductName, productName(channel), "The installer installed another channel");
  assert.equal(info.ProductVersion, version(expected), "The installed app has another version");
  return executable;
}

/** Only the explicitly listed environment reaches the app; WebView2 keeps its cache outside the profile. */
export function isolatedWindowsEnvironment(
  system: string,
  fixture: Fixture,
  data: string,
  webViewCache: string,
  debugBacktrace: boolean,
) {
  const localAppData = join(fixture.home, "LocalAppData");
  const appData = join(fixture.home, "AppData");
  const temporary = join(fixture.home, "tmp");
  for (const directory of [localAppData, appData, temporary]) mkdirSync(directory, { recursive: true });
  return {
    ...(debugBacktrace ? { CATCH_SMOKE_BACKTRACE: "1" } : {}),
    SystemRoot: system,
    WINDIR: system,
    PATH: [join(system, "System32"), system].join(";"),
    HOME: fixture.home,
    USERPROFILE: fixture.home,
    LOCALAPPDATA: localAppData,
    APPDATA: appData,
    TEMP: temporary,
    TMP: temporary,
    WEBVIEW2_USER_DATA_FOLDER: webViewCache,
    CATCH_DATA_DIR: data,
    // A smoke run is not a user: its startup errors must never reach the product's statistics.
    CATCH_TELEMETRY: "0",
    CLAUDE_CONFIG_DIR: join(fixture.home, ".claude"),
    CODEX_HOME: join(fixture.home, ".codex"),
  };
}

/** A normal close lets WebView2 release its profile before the runner deletes it. */
export function closeWindow(shell: string) {
  return (pid: number) => {
    execFileSync(
      shell,
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "$app = Get-Process -Id $env:CATCH_SMOKE_APP_PID -ErrorAction SilentlyContinue; " +
          "if ($app) { $null = $app.CloseMainWindow() }",
      ],
      { timeout: 5_000, env: { ...process.env, CATCH_SMOKE_APP_PID: String(pid) } },
    );
  };
}
