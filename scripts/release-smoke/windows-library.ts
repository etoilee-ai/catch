// Exercise the Dev uninstaller only on an ephemeral Windows desktop. Its checkbox
// targets both Windows known folders, independently of the app's environment.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { hostedWindows, installNsis } from "./windows-package.ts";

export function emptyDevProfile() {
  hostedWindows();
  const id = "ai.etoilee.catch.dev";
  const { LOCALAPPDATA, APPDATA } = process.env;
  assert.ok(LOCALAPPDATA && APPDATA);
  for (const base of [LOCALAPPDATA, APPDATA]) {
    assert.ok(!existsSync(join(base, id)), "The disposable runner already has Catch Dev data");
  }
  return join(LOCALAPPDATA, id);
}

function verify(root: string, files: Map<string, Buffer>) {
  for (const [relative, body] of files) {
    const path = join(root, relative);
    assert.deepEqual(readFileSync(path), body);
    // Git for Windows supplies Bash and Vim on the hosted image. Read each file
    // with no startup scripts, user configuration or Catch command on PATH.
    execFileSync(
      join(process.env.ProgramFiles!, "Git", "bin", "bash.exe"),
      [
        "--noprofile",
        "--norc",
        "-ec",
        `
      export PATH=/usr/bin
      if command -v catch-dev || command -v catch; then exit 1; fi
      vim -Nu NONE -n -i NONE -R -es -c 'if !search("catch:conversation:", "cw") || !search("## User", "w") | cquit | endif' -c 'qa!' -- "$(cygpath -u "$1")"
    `,
        "read-markdown",
        path,
      ],
      { timeout: 30_000 },
    );
  }
}

export function readConversations(root: string) {
  const files = new Map<string, Buffer>();
  for (const project of readdirSync(root, { withFileTypes: true })) {
    if (!project.isDirectory()) continue;
    for (const file of readdirSync(join(root, project.name), { withFileTypes: true })) {
      if (!file.isFile() || !file.name.endsWith(".md")) continue;
      const relative = join(project.name, file.name);
      files.set(relative, readFileSync(join(root, relative)));
    }
  }
  return files;
}

export function snapshotLibrary(data: string, scratch: string) {
  const root = join(data, "Catch Sessions");
  const external = join(scratch, "external", "Catch Sessions");
  const files = readConversations(root);
  assert.equal(files.size, 2, "Expected both exported fixture conversations after exit");
  // Isolate NSIS's path policy from the engine's separate move tests.
  cpSync(root, external, { recursive: true, errorOnExist: true, force: false });
  verify(root, files);
  verify(external, files);
  return (installation: string, installer: string) => {
    const { powershell } = hostedWindows();
    const cli = join(installation, "bin", "catch-dev.exe");
    assert.ok(!existsSync(cli), "The silent uninstall left the CLI installed");
    verify(root, files);
    verify(external, files);
    process.stdout.write("After exit and silent uninstall: both libraries readable in Vim\n");
    installNsis(powershell, installer, installation);
    assert.ok(existsSync(cli));
    verify(root, files);
    execFileSync(
      powershell,
      [
        "-NoProfile",
        "-NonInteractive",
        "-EncodedCommand",
        Buffer.from(removeData, "utf16le").toString("base64"),
      ],
      { timeout: 120_000, env: { ...process.env, CATCH_SMOKE_INSTALL_DIR: installation }, stdio: "inherit" },
    );
    assert.ok(!existsSync(cli) && !existsSync(join(installation, "catch-desktop.exe")));
    assert.ok(!existsSync(root), "Checked uninstall retained the default library");
    verify(external, files);
    return { files: files.size, editor: "Vim", silent: "both retained", checked: "only external retained" };
  };
}

// _?= keeps the wizard in this process. Only invoke controls owned by that PID.
const removeData = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
# NSIS creates a native checkbox without a UI Automation TogglePattern.
# BM_GETCHECK reads the same state the confirmation page consumes.
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class InstallerButton {
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
  [DllImport("user32.dll")] static extern IntPtr SendMessageW(IntPtr window, uint message, IntPtr w, IntPtr l);
  static IntPtr Send(int handle, int process, uint message) {
    IntPtr window = new IntPtr(handle);
    uint pid;
    if (GetWindowThreadProcessId(window, out pid) == 0 || pid != process)
      throw new InvalidOperationException("Expected a button on the Dev uninstaller");
    return SendMessageW(window, message, IntPtr.Zero, IntPtr.Zero);
  }
  public static int State(int handle, int process) { return Send(handle, process, 0x00F0).ToInt32(); }
  public static void Click(int handle, int process) { Send(handle, process, 0x00F5); }
}
'@
$dir = $env:CATCH_SMOKE_INSTALL_DIR
$process = Start-Process -FilePath (Join-Path $dir 'uninstall.exe') -ArgumentList ('_?=' + $dir) -PassThru
$element = [System.Windows.Automation.AutomationElement]
$scope = [System.Windows.Automation.TreeScope]
$owner = New-Object System.Windows.Automation.PropertyCondition($element::ProcessIdProperty, $process.Id)
function Find-Control($label) {
  $until = (Get-Date).AddSeconds(30)
  do {
    $nodes = foreach ($window in $element::RootElement.FindAll($scope::Children, $owner)) {
      $window.FindAll($scope::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
    }
    foreach ($node in $nodes) {
      if ($node.Current.IsEnabled -and ($node.Current.Name -replace '&','') -eq $label -and
          $node.Current.ClassName -eq 'Button' -and $node.Current.NativeWindowHandle) {
        return $node.Current.NativeWindowHandle
      }
    }
    Start-Sleep -Milliseconds 200
  } while ((Get-Date) -lt $until -and !$process.HasExited)
  throw "Missing uninstall control $label. Saw $($nodes.Current.Name -join ', ')"
}
$box = Find-Control 'Delete the application data'
if ([InstallerButton]::State($box, $process.Id) -ne 0) { throw 'Delete data must default to off' }
[InstallerButton]::Click($box, $process.Id)
if ([InstallerButton]::State($box, $process.Id) -ne 1) { throw 'Could not check delete data' }
Write-Output "Checked 'Delete the application data' (initially off)"
[InstallerButton]::Click((Find-Control 'Uninstall'), $process.Id)
[InstallerButton]::Click((Find-Control 'Close'), $process.Id)
if (!$process.WaitForExit(15000) -or $process.ExitCode -ne 0) { throw 'Uninstall failed' }
`;
