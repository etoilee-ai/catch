// Uninstalling removes the `Path` entry settings added for the command, and nothing else of the
// user's `Path` (ADR-0015 §3). The installer's hook runs the command to do it, so a package that
// carries none has nothing to check. This writes the current user's `Path`, so it runs only on an
// ephemeral GitHub-hosted Windows runner, and puts the value back afterwards.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { shipsCli } from "../cli-command.ts";
import { productName, type Channel } from "./package.ts";

type PathValue = { value: string | null; kind: string | null };

function powershell(shell: string, command: string, env: Record<string, string> = {}) {
  return execFileSync(shell, ["-NoProfile", "-NonInteractive", "-Command", command], {
    env: { ...process.env, ...env },
    timeout: 120_000,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  });
}

/** The user's `Path` as stored, `%NAME%` references unexpanded, and the kind of value it is. */
function readPath(shell: string): PathValue {
  return JSON.parse(
    powershell(
      shell,
      "$key = Get-Item -LiteralPath 'HKCU:\\Environment'; " +
        "$kind = if ($key.GetValueNames() -contains 'Path') { $key.GetValueKind('Path').ToString() } else { $null }; " +
        "@{ value = $key.GetValue('Path', $null, 'DoNotExpandEnvironmentNames'); kind = $kind } | ConvertTo-Json -Compress",
    ),
  ) as PathValue;
}

function writePath(shell: string, path: PathValue) {
  powershell(
    shell,
    path.value === null
      ? "Remove-ItemProperty -LiteralPath 'HKCU:\\Environment' -Name Path -ErrorAction SilentlyContinue"
      : "$null = New-ItemProperty -LiteralPath 'HKCU:\\Environment' -Name Path -Force " +
          "-Value $env:CATCH_SMOKE_PATH -PropertyType $env:CATCH_SMOKE_PATH_KIND",
    path.value === null
      ? {}
      : { CATCH_SMOKE_PATH: path.value, CATCH_SMOKE_PATH_KIND: path.kind ?? "ExpandString" },
  );
}

/**
 * Puts the command on `Path` as settings do, beside entries that must survive: one longer than
 * NSIS's strings and one that only expands. Uninstalls `installation` silently and checks that
 * only Catch's entry and its record are gone. Returns whether there was a command to check.
 */
export function exerciseUninstall(shell: string, installation: string, channel: Channel) {
  if (!shipsCli(channel)) return false;
  const original = readPath(shell);
  const kept = [
    ...(original.value ? [original.value] : []),
    `C:\\catch-smoke\\${"long-entry-".repeat(110)}`,
    "%SystemRoot%\\catch-smoke-kept",
  ].join(";");
  // The app's key the installer made, where settings record the entry they add.
  const key = `HKCU:\\Software\\etoilee\\${productName(channel)}`;
  const entry = join(installation, "bin");
  try {
    writePath(shell, { value: `${kept};${entry}`, kind: "ExpandString" });
    powershell(
      shell,
      "if (-not (Test-Path -LiteralPath $env:CATCH_SMOKE_KEY)) { $null = New-Item -Path $env:CATCH_SMOKE_KEY -Force }; " +
        "$null = New-ItemProperty -LiteralPath $env:CATCH_SMOKE_KEY -Name PathEntry -Value $env:CATCH_SMOKE_ENTRY -PropertyType String -Force",
      { CATCH_SMOKE_KEY: key, CATCH_SMOKE_ENTRY: entry },
    );
    // `_?=` keeps the uninstaller in place, so this waits for it; NSIS reads the rest of the line as
    // the directory, spaces included.
    powershell(
      shell,
      "$ErrorActionPreference = 'Stop'; " +
        "$uninstaller = Start-Process -FilePath (Join-Path $env:CATCH_SMOKE_INSTALL_DIR 'uninstall.exe') " +
        "-ArgumentList @('/S', ('_?=' + $env:CATCH_SMOKE_INSTALL_DIR)) -Wait -PassThru; exit $uninstaller.ExitCode",
      { CATCH_SMOKE_INSTALL_DIR: installation },
    );
    assert.ok(!existsSync(join(installation, "catch-desktop.exe")), "The uninstaller left the app");
    assert.deepEqual(
      readPath(shell),
      { value: kept, kind: "ExpandString" },
      "Uninstalling must remove Catch's Path entry and keep every other one as it was",
    );
    const record = powershell(
      shell,
      "(Get-ItemProperty -LiteralPath $env:CATCH_SMOKE_KEY -Name PathEntry -ErrorAction SilentlyContinue).PathEntry",
      { CATCH_SMOKE_KEY: key },
    );
    assert.equal(record.trim(), "", "Uninstalling must remove the record of the entry");
  } finally {
    writePath(shell, original);
  }
  return true;
}
