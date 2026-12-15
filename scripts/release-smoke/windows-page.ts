// Ends the page's WebView2 renderers and finds the recovery dialog the app then shows, for the
// `--end-content-process` check of windows.ts.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { recoveryDialog, type PageControl } from "./app.ts";

/** Runs a PowerShell script, encoded so its lines and quotes reach PowerShell as written. */
function script(powershell: string, source: string, env: Record<string, string>) {
  return execFileSync(
    powershell,
    ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(source, "utf16le").toString("base64")],
    { encoding: "utf8", timeout: 30_000, env: { ...process.env, ...env } },
  ).trim();
}

const endRenderers = `$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$all = @(Get-CimInstance Win32_Process | Where-Object Name -eq 'msedgewebview2.exe')
$browsers = @($all | Where-Object { $_.ParentProcessId -eq [uint32]$env:CATCH_SMOKE_APP_PID } | ForEach-Object ProcessId)
$renderers = @($all | Where-Object { ($browsers -contains $_.ParentProcessId) -and ($_.CommandLine -like '*--type=renderer*') })
# A renderer that ended since it was listed needs nothing more.
$renderers | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
$renderers.Count`;

/**
 * The recovery dialog is a task dialog owned by the app's window. UI Automation lists it under
 * that window, or beside it among the app's top-level windows.
 */
const findTaskDialog = `$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$element = [System.Windows.Automation.AutomationElement]
$scope = [System.Windows.Automation.TreeScope]
$app = New-Object System.Windows.Automation.PropertyCondition($element::ProcessIdProperty, [int]$env:CATCH_SMOKE_APP_PID)
$windowType = New-Object System.Windows.Automation.PropertyCondition($element::ControlTypeProperty, [System.Windows.Automation.ControlType]::Window)
$everything = [System.Windows.Automation.Condition]::TrueCondition
$seen = @()
foreach ($top in $element::RootElement.FindAll($scope::Children, $app)) {
  foreach ($dialog in @($top) + @($top.FindAll($scope::Children, $windowType))) {
    $seen += $dialog.Current.Name
    if ($dialog.Current.Name -ne $env:CATCH_SMOKE_DIALOG_TITLE) { continue }
    # The task dialog draws its buttons itself; they are matched by name, whatever control type
    # UI Automation reports for them.
    $inside = @($dialog.FindAll($scope::Descendants, $everything))
    $named = { param($label) @($inside | Where-Object { $_.Current.Name -eq $label }) }
    if ((& $named $env:CATCH_SMOKE_DIALOG_RELOAD).Count -eq 0 -or (& $named $env:CATCH_SMOKE_DIALOG_QUIT).Count -eq 0) {
      $seen += 'containing ' + (($inside | ForEach-Object { $_.Current.ControlType.ProgrammaticName + ' "' + $_.Current.Name + '"' }) -join ', ')
      continue
    }
    if ($env:CATCH_SMOKE_DIALOG_PRESS) {
      # The label may sit inside the element that takes the press: use the nearest one that can be
      # invoked, or else click the label where it is drawn.
      $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
      $labels = & $named $env:CATCH_SMOKE_DIALOG_PRESS
      foreach ($node in $labels) {
        while ($node -ne $null -and -not $node.Equals($dialog)) {
          $invoke = $null
          if ($node.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$invoke)) {
            $invoke.Invoke()
            'found'
            exit 0
          }
          $node = $walker.GetParent($node)
        }
      }
      Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class SmokeMouse { [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr window); [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y); [DllImport("user32.dll")] static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extra); public static void Click(int x, int y) { SetCursorPos(x, y); mouse_event(2, 0, 0, 0, UIntPtr.Zero); mouse_event(4, 0, 0, 0, UIntPtr.Zero); } }'
      # Bringing the dialog to the front may be refused; a click on a visible dialog lands anyway.
      [void][SmokeMouse]::SetForegroundWindow([IntPtr]$dialog.Current.NativeWindowHandle)
      $box = $labels[0].Current.BoundingRectangle
      if ($box.IsEmpty) { throw ('The label ' + $env:CATCH_SMOKE_DIALOG_PRESS + ' has no place on screen to click') }
      [SmokeMouse]::Click([int]($box.X + $box.Width / 2), [int]($box.Y + $box.Height / 2))
    }
    'found'
    exit 0
  }
}
'windows: ' + ($seen -join ' | ')`;

/** Finds the recovery dialog saying `dialog` on the app's window and, given a button, presses it. */
function recoveryTaskDialog(powershell: string, pid: number, dialog: PageControl["dialog"], button = "") {
  return script(powershell, findTaskDialog, {
    CATCH_SMOKE_APP_PID: String(pid),
    CATCH_SMOKE_DIALOG_TITLE: dialog.title,
    CATCH_SMOKE_DIALOG_RELOAD: dialog.reload,
    CATCH_SMOKE_DIALOG_QUIT: dialog.quit,
    CATCH_SMOKE_DIALOG_PRESS: button,
  });
}

export function windowsPage(powershell: string, logsEachReady: boolean): PageControl {
  // wry gives WebView2 the Windows display language, so the page runs in the runner's English.
  // The macOS smoke test starts the page in Chinese and shows the words came from the page.
  const dialog = recoveryDialog.en;
  return {
    logsEachReady,
    dialog,
    // WebView2's browser process is the app's child, and its renderers are the browser's.
    endContent: (pid) => Number(script(powershell, endRenderers, { CATCH_SMOKE_APP_PID: String(pid) })) > 0,
    look: (pid) => recoveryTaskDialog(powershell, pid, dialog),
    press(pid, button) {
      assert.equal(
        recoveryTaskDialog(powershell, pid, dialog, button),
        "found",
        `No recovery dialog to choose ${button} in`,
      );
    },
  };
}
