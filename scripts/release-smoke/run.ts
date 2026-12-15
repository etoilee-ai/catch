import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { exerciseApp, isolatedEnvironment, recoveryDialog, type PageControl } from "./app.ts";
import { prepareContinuation } from "./continuation.ts";
import { macConversation, showWindow } from "./native-conversation.ts";
import { exerciseCli } from "./cli.ts";
import { exerciseAgents } from "./agent-package.ts";
import { verifyAgentSignatures } from "./agent-signatures.ts";
import { prepareFixture, retireSource } from "./fixtures.ts";
import {
  createScratch,
  parseChannel,
  inspectApp,
  installApp,
  installDmg,
  installPrevious,
} from "./package.ts";
import { firstStable } from "../release-promotion/targets.ts";
import { downloadPrevious, readPrevious, stableFeed, version, type Previous } from "./previous.ts";

const { values } = parseArgs({
  options: {
    app: { type: "string" },
    dmg: { type: "string" },
    channel: { type: "string" },
    version: { type: "string" },
    output: { type: "string" },
    signed: { type: "boolean" },
    "offline-agent": { type: "string" },
    previous: { type: "boolean" },
    bootstrap: { type: "boolean" },
    "debug-backtrace": { type: "boolean" },
    "end-content-process": { type: "boolean" },
  },
});
if (process.platform !== "darwin") throw new Error("The native package smoke test requires macOS");
if (Boolean(values.app) === Boolean(values.dmg)) throw new Error("Select exactly one --app or --dmg");
if (!values.channel || !values.output) throw new Error("--channel and --output are required");
if (values.bootstrap && !values.previous) throw new Error("--bootstrap requires --previous");
if (values.previous && !values.signed)
  throw new Error("The predecessor upgrade test requires a signed candidate");
const expectedChannel = parseChannel(values.channel);
const debugBacktrace = values["debug-backtrace"] ?? false;
if (debugBacktrace && (expectedChannel !== "dev" || values.signed))
  throw new Error("Debug backtraces are only available for isolated dev-package smoke tests");
if (values.previous && expectedChannel !== "stable")
  throw new Error("Only a stable candidate can upgrade the stable profile");
const endContent = values["end-content-process"] ?? false;
if (endContent && process.env.GITHUB_ACTIONS !== "true")
  throw new Error(
    "--end-content-process ends WebKit processes started during the run; use an Actions runner",
  );
const logEachUiReady = expectedChannel === "dev" && process.env.CATCH_SMOKE_LOG_UI_READY === "1";
const configured = JSON.parse(
  readFileSync(new URL("../../apps/desktop/src-tauri/tauri.conf.json", import.meta.url), "utf8"),
) as { version: string };
const expectedVersion = version(values.version ?? configured.version);
const output = resolve(values.output);
mkdirSync(output, { recursive: true });
const scratch = createScratch();
const report: Record<string, unknown> = {
  platform: process.platform,
  channel: expectedChannel,
  version: expectedVersion,
  architecture: process.arch,
  fresh: "pending",
  restart: "pending",
  continuation: values["offline-agent"] ? "pending" : "not-requested",
  upgrade: values.previous ? "pending" : "not-requested",
};
try {
  const destination = join(scratch, "Applications");
  const app = values.dmg
    ? installDmg(resolve(values.dmg), destination, expectedChannel)
    : installApp(resolve(values.app!), destination, expectedChannel);
  const executable = inspectApp(app, expectedChannel, expectedVersion, values.signed ?? false);
  if (values.signed) verifyAgentSignatures(join(app, "Contents", "Resources", "agents"));
  await exerciseAgents(join(app, "Contents", "Resources", "agents"), join(scratch, "adapter-home"));
  report.adapters = "passed";
  const fresh = prepareFixture(join(scratch, "fresh-home"));
  const native = values["offline-agent"] ? macConversation(join(fresh.home, "native-ui")) : undefined;
  const show = native ? (pid: number) => showWindow(native, pid) : undefined;
  const continuation = values["offline-agent"]
    ? prepareContinuation(resolve(values["offline-agent"]), fresh, native!, join(output, "fresh"))
    : undefined;
  await exerciseApp(executable, join(fresh.home, "data"), fresh, join(output, "fresh"), true, {
    debugBacktrace,
    show,
    page: endContent
      ? macPage(webContentProcesses(), logEachUiReady, continuation ? recoveryDialog.en : recoveryDialog.zh)
      : undefined,
    continuation: continuation?.exercise,
    environment: continuation
      ? {
          ...isolatedEnvironment(fresh.home, join(fresh.home, "data"), debugBacktrace),
          ...continuation.environment,
        }
      : undefined,
    // The page follows the app's preferred languages; Chinese makes the recovery dialog's words
    // the ones the page sent, not the shell's English.
    launchArguments: continuation
      ? ["-AppleLanguages", "(en)"]
      : endContent
        ? ["-AppleLanguages", "(zh-Hans)"]
        : [],
    secondLaunch: true,
  });
  report.fresh = "passed";
  if (continuation) report.continuation = "passed";
  const environment = isolatedEnvironment(fresh.home, join(fresh.home, "data"));
  const bin = join(app, "Contents", "Resources", "bin");
  const cli = exerciseCli(bin, expectedChannel, expectedVersion, fresh, environment);
  if (cli && values.signed)
    execFileSync("/usr/bin/codesign", ["--verify", "--strict", cli], { stdio: "pipe" });
  const restarted = retireSource(fresh);
  await exerciseApp(executable, join(fresh.home, "data"), restarted, join(output, "restart"), true, {
    debugBacktrace,
    show,
  });
  report.restart = "passed";
  if (values.previous) {
    const repository = process.env.GITHUB_REPOSITORY;
    const key = process.env.CATCH_UPDATER_PUBLIC_KEY;
    if (!repository || !key)
      throw new Error("Previous-stable verification requires the GitHub repository and updater public key");
    const previous = (await readPrevious(
      stableFeed(repository, process.arch === "arm64" ? "macos-aarch64" : "macos-x86_64"),
      process.arch === "arm64" ? "macos-aarch64" : "macos-x86_64",
      expectedVersion,
      { bootstrap: values.bootstrap },
    )) as Previous | null;
    if (!previous) report.upgrade = firstStable;
    else {
      report.previousVersion = previous.version;
      const archive = await downloadPrevious(previous, scratch, key);
      const oldApp = installPrevious(archive, join(scratch, "previous-Applications"));
      const oldExecutable = inspectApp(oldApp, "stable", previous.version, true);
      const fixture = prepareFixture(join(scratch, "upgrade-home"));
      const data = join(fixture.home, "data");
      await exerciseApp(oldExecutable, data, fixture, join(output, "previous"), false, { show });
      const retired = retireSource(fixture);
      await exerciseApp(executable, data, retired, join(output, "upgrade"), true, { show });
      report.upgrade = "passed";
    }
  }
  report.result = "passed";
} catch (error) {
  report.result = "failed";
  report.error = error instanceof Error ? error.message : "Smoke test failed";
  throw error;
} finally {
  writeFileSync(join(output, "report.json"), JSON.stringify(report, null, 2) + "\n");
  rmSync(scratch, { recursive: true, force: true });
}

/**
 * The page's content processes are the WebKit ones started after `runner` was listed. The recovery
 * dialog is a sheet on the app's window, read and pressed through System Events.
 */
function macPage(
  runner: Set<number>,
  logsEachReady: boolean,
  dialog: PageControl["dialog"] = recoveryDialog.zh,
): PageControl {
  return {
    logsEachReady,
    dialog,
    endContent() {
      let ended = false;
      for (const pid of webContentProcesses()) {
        if (runner.has(pid)) continue;
        try {
          process.kill(pid, "SIGKILL");
          ended = true;
        } catch (error) {
          // A process that ended since it was listed needs nothing more.
          if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
        }
      }
      return ended;
    },
    look: (pid) => recoverySheet(pid, dialog),
    press(pid, button) {
      assert.equal(recoverySheet(pid, dialog, button), "found", `No recovery dialog to choose ${button} in`);
    },
  };
}

/** Finds the recovery dialog saying `dialog` on the app's window and, given a button, presses it. */
function recoverySheet(pid: number, dialog: PageControl["dialog"], button = "") {
  const script = `on run argv
    set appPid to (item 1 of argv) as integer
    set AppleScript's text item delimiters to " | "
    tell application "System Events"
      set appProcesses to every application process whose unix id is appPid
      if appProcesses is {} then return "no app process"
      set seen to {}
      repeat with appWindow in windows of (item 1 of appProcesses)
        set end of seen to ((name of appWindow) as text) & " (" & (count of sheets of appWindow) & " sheets)"
        repeat with alertSheet in sheets of appWindow
          set texts to value of every static text of alertSheet
          set labels to name of every button of alertSheet
          try
            set end of seen to "sheet: " & (texts as text) & " / " & (labels as text)
          end try
          if texts contains (item 2 of argv) and labels contains (item 3 of argv) and labels contains (item 4 of argv) then
            if (item 5 of argv) is not "" then click (first button of alertSheet whose name is (item 5 of argv))
            return "found"
          end if
        end repeat
      end repeat
    end tell
    return "windows: " & (seen as text)
  end run`;
  return execFileSync(
    "/usr/bin/osascript",
    ["-e", script, String(pid), dialog.title, dialog.reload, dialog.quit, button],
    { encoding: "utf8", timeout: 30_000 },
  ).trim();
}

/**
 * WebKit starts content processes through launchd, so they are not the app's children. On an
 * ephemeral runner, this user's ones that appear after the launch began belong to the app; the
 * system starts WebKit content processes of its own under other users.
 */
function webContentProcesses() {
  try {
    const listed = execFileSync(
      "/usr/bin/pgrep",
      ["-U", String(userInfo().uid), "-f", "com.apple.WebKit.WebContent"],
      { encoding: "utf8" },
    );
    return new Set(listed.split("\n").filter(Boolean).map(Number));
  } catch (error) {
    // pgrep exits with 1 when no process matches.
    if ((error as { status?: number }).status === 1) return new Set<number>();
    throw error;
  }
}
