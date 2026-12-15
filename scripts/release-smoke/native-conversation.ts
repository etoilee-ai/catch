// Drive the installed WebView through native accessibility, without a debug port or injected IPC.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

export type NativeAction = {
  action: "find" | "press" | "fill" | "show";
  role: "button" | "menuitem" | "input" | "text";
  name: string;
  exact?: boolean;
  prefix?: boolean;
  value?: string;
  within?: string;
};
export type ConversationControl = (pid: number, action: NativeAction) => boolean;

// Native AX references retain the requested PID even when another app has the same process name.
const macSource = `import Foundation
import ApplicationServices

func fail(_ message: String) -> Never {
    FileHandle.standardError.write(Data((message + "\\n").utf8))
    exit(2)
}
func attribute(_ element: AXUIElement, _ name: String) -> AnyObject? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success else { return nil }
    return value
}
guard CommandLine.arguments.count == 8, let pid = Int32(CommandLine.arguments[1]), pid > 0 else { fail("Invalid native app PID") }
guard AXIsProcessTrusted() else { fail("Native app smoke requires Accessibility permission") }
let action = CommandLine.arguments[2]
let wantedRole = CommandLine.arguments[3]
let wantedName = CommandLine.arguments[4]
let exact = CommandLine.arguments[5] == "true"
let prefix = CommandLine.arguments[5] == "prefix"
let within = CommandLine.arguments[7]
let roles: [String: Set<String>] = ["button": ["AXButton", "AXPopUpButton", "AXMenuButton"], "menuitem": ["AXMenuItem", "AXButton"], "input": ["AXTextArea", "AXTextField"], "text": ["AXStaticText", "AXHeading"]]
let app = AXUIElementCreateApplication(pid)
AXUIElementSetMessagingTimeout(app, 3)
_ = AXUIElementSetAttributeValue(app, "AXManualAccessibility" as CFString, kCFBooleanTrue)
if action == "show" {
    guard let window = (attribute(app, kAXWindowsAttribute) as? [AXUIElement])?.first else { print("missing"); exit(0) }
    guard AXUIElementSetAttributeValue(app, kAXFrontmostAttribute as CFString, kCFBooleanTrue) == .success,
          AXUIElementPerformAction(window, kAXRaiseAction as CFString) == .success else { print("missing"); exit(0) }
    print("found"); exit(0)
}
var pending: [(AXUIElement, Bool)] = [(app, within.isEmpty)]
var matches: [AXUIElement] = []
var visited = 0
while let (node, parentScope) = pending.popLast() {
    visited += 1
    if visited > 10000 { fail("Native accessibility tree exceeded 10000 elements") }
    let role = attribute(node, kAXRoleAttribute) as? String ?? ""
    let scopeNames = [kAXTitleAttribute, kAXDescriptionAttribute].compactMap { attribute(node, $0) as? String }
    let scoped = parentScope || (role == "AXGroup" && scopeNames.contains(where: { $0.contains(within) }))
    if scoped && roles[wantedRole]?.contains(role) == true {
        let labels = [kAXTitleAttribute, kAXDescriptionAttribute, kAXValueAttribute].compactMap { attribute(node, $0) as? String }
        if labels.contains(where: { prefix ? $0.hasPrefix(wantedName) : exact ? $0 == wantedName : $0.contains(wantedName) }) {
            if action == "find" { print("found"); exit(0) }
            if !matches.contains(where: { CFEqual($0, node) }) { matches.append(node) }
            if matches.count > 1 { fail("Ambiguous native accessibility target") }
        }
    }
    pending.append(contentsOf: (attribute(node, kAXChildrenAttribute) as? [AXUIElement] ?? []).reversed().map { ($0, scoped) })
}
guard let node = matches.first else { print("missing"); exit(0) }
if attribute(node, kAXEnabledAttribute) as? Bool == false { print("missing"); exit(0) }
let result: AXError
if action == "press" {
    result = AXUIElementPerformAction(node, kAXPressAction as CFString)
} else {
    _ = AXUIElementSetAttributeValue(node, kAXFocusedAttribute as CFString, kCFBooleanTrue)
    result = AXUIElementSetAttributeValue(node, kAXValueAttribute as CFString, CommandLine.arguments[6] as CFString)
}
guard result == .success else { fail("Native accessibility action failed: " + String(result.rawValue)) }
print("found")`;

const windowsScript = `$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$e = [System.Windows.Automation.AutomationElement]
$scope = [System.Windows.Automation.TreeScope]
$app = New-Object System.Windows.Automation.PropertyCondition($e::ProcessIdProperty, [int]$env:CATCH_SMOKE_APP_PID)
$types = @{ button = 'Button'; menuitem = 'MenuItem'; input = 'Edit'; text = 'Text' }
$matches = @()
foreach ($window in $e::RootElement.FindAll($scope::Children, $app)) {
  if ($env:CATCH_SMOKE_ACTION -eq 'show') { $window.SetFocus(); 'found'; exit 0 }
  $roots = @($window)
  if ($env:CATCH_SMOKE_WITHIN) {
    $named = New-Object System.Windows.Automation.PropertyCondition($e::NameProperty, $env:CATCH_SMOKE_WITHIN)
    $roots = @($window.FindAll($scope::Descendants, $named))
  }
  foreach ($root in $roots) {
  foreach ($node in $root.FindAll($scope::Descendants, [System.Windows.Automation.Condition]::TrueCondition)) {
    if ($node.Current.ControlType.ProgrammaticName -ne ('ControlType.' + $types[$env:CATCH_SMOKE_ROLE])) { continue }
    $name = $node.Current.Name
    $named = if ($env:CATCH_SMOKE_EXACT -eq 'prefix') { $name.StartsWith($env:CATCH_SMOKE_NAME, [StringComparison]::Ordinal) } elseif ($env:CATCH_SMOKE_EXACT -eq 'true') { $name -ceq $env:CATCH_SMOKE_NAME } else { $name.Contains($env:CATCH_SMOKE_NAME) }
    if ($named) { $matches += $node }
  }
}
}
if ($matches.Count -eq 0) { 'missing'; exit 0 }
if ($env:CATCH_SMOKE_ACTION -eq 'find') { 'found'; exit 0 }
if ($matches.Count -ne 1) { throw 'Ambiguous native accessibility target' }
$node = $matches[0]
if (-not $node.Current.IsEnabled) { 'missing'; exit 0 }
if ($env:CATCH_SMOKE_ACTION -eq 'press') {
  $pattern = $null
  if ($node.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$pattern)) {
    $pattern.Invoke()
  } elseif ($node.TryGetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern, [ref]$pattern)) {
    $pattern.Expand()
  } else {
    $available = ($node.GetSupportedPatterns() | ForEach-Object { $_.ProgrammaticName }) -join ', '
    throw ('Native target has no press pattern: ' + $env:CATCH_SMOKE_NAME + ' (' + $available + ')')
  }
} else {
  $node.SetFocus()
  $value = $node.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
  $value.SetValue($env:CATCH_SMOKE_VALUE)
}
'found'`;

/** WebViews may suspend animation frames while a directly launched app stays behind another app. */
export async function showWindow(control: ConversationControl, pid: number) {
  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline) {
    if (control(pid, { action: "show", role: "button", name: "" })) return;
    await delay(200);
  }
  throw new Error("The installed app did not expose its native window in 45 seconds");
}

export function macConversation(directory: string): ConversationControl {
  mkdirSync(directory, { recursive: true });
  const source = join(directory, "native-control.swift");
  const executable = join(directory, "native-control");
  writeFileSync(source, macSource);
  execFileSync("/usr/bin/xcrun", ["swiftc", source, "-o", executable], { timeout: 120_000, stdio: "pipe" });
  return (pid, action) =>
    execFileSync(
      executable,
      [
        String(pid),
        action.action,
        action.role,
        action.name,
        action.prefix ? "prefix" : String(action.exact ?? true),
        action.value ?? "",
        action.within ?? "",
      ],
      { encoding: "utf8", timeout: 15_000 },
    ).trim() === "found";
}

export function windowsConversation(powershell: string): ConversationControl {
  return (pid, action) =>
    execFileSync(
      powershell,
      [
        "-NoProfile",
        "-NonInteractive",
        "-EncodedCommand",
        Buffer.from(windowsScript, "utf16le").toString("base64"),
      ],
      {
        encoding: "utf8",
        timeout: 15_000,
        env: {
          ...process.env,
          CATCH_SMOKE_APP_PID: String(pid),
          CATCH_SMOKE_ACTION: action.action,
          CATCH_SMOKE_ROLE: action.role,
          CATCH_SMOKE_NAME: action.name,
          CATCH_SMOKE_EXACT: action.prefix ? "prefix" : String(action.exact ?? true),
          CATCH_SMOKE_VALUE: action.value ?? "",
          CATCH_SMOKE_WITHIN: action.within ?? "",
        },
      },
    ).trim() === "found";
}
