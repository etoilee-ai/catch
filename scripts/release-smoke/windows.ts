// The Windows counterpart of run.ts: install the NSIS package silently, launch it on a fresh profile,
// restart it, uninstall it, and for a stable candidate upgrade the published stable Windows package
// in place.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { firstStable, firstWindows } from "../release-promotion/targets.ts";
import { exerciseApp, type PageControl } from "./app.ts";
import { prepareContinuation } from "./continuation.ts";
import { windowsConversation } from "./native-conversation.ts";
import { exerciseCli } from "./cli.ts";
import { exerciseUninstall } from "./windows-uninstall.ts";
import { emptyDevProfile, snapshotLibrary } from "./windows-library.ts";
import { exerciseAgents } from "./agent-package.ts";
import { prepareFixture, retireSource, type Fixture } from "./fixtures.ts";
import { parseChannel } from "./package.ts";
import { downloadPrevious, readPrevious, stableFeed, version } from "./previous.ts";
import {
  closeWindow,
  hostedWindows,
  inspectInstallation,
  installNsis,
  isolatedWindowsEnvironment,
} from "./windows-package.ts";
import { windowsPage } from "./windows-page.ts";

const { values } = parseArgs({
  options: {
    installer: { type: "string" },
    channel: { type: "string" },
    version: { type: "string" },
    output: { type: "string" },
    previous: { type: "boolean" },
    "offline-agent": { type: "string" },
    bootstrap: { type: "boolean" },
    "first-windows": { type: "boolean" },
    "end-content-process": { type: "boolean" },
    "markdown-uninstall": { type: "boolean" },
  },
});
const { system, runnerTemp, powershell } = hostedWindows();
if (!values.installer || !values.channel || !values.output)
  throw new Error("--installer, --channel and --output are required");
if ((values.bootstrap || values["first-windows"]) && !values.previous)
  throw new Error("--bootstrap and --first-windows require --previous");
const expectedChannel = parseChannel(values.channel);
if (values["markdown-uninstall"] && (expectedChannel !== "dev" || !values["offline-agent"]))
  throw new Error("Markdown uninstall checks need the Dev installer and offline first-run flow");
const devProfile = values["markdown-uninstall"] ? emptyDevProfile() : undefined;
if (values.previous && expectedChannel !== "stable")
  throw new Error("Only a stable candidate can upgrade the stable installation");
const configured = JSON.parse(
  readFileSync(new URL("../../apps/desktop/src-tauri/tauri.conf.json", import.meta.url), "utf8"),
) as { version: string };
const expectedVersion = version(values.version ?? configured.version);
const installer = resolve(values.installer);
const output = resolve(values.output);
mkdirSync(output, { recursive: true });
const scratch = mkdtempSync(join(runnerTemp, "catch-windows-smoke-"));
// WebView2 can keep its cache files open after the app closes. Put that cache under the
// disposable hosted runner's temp root, apart from the fixture and database we remove below.
const webViewCache = mkdtempSync(join(runnerTemp, "catch-windows-webview-"));
// Only the isolated dev package prints its bounded output and backtraces in CI.
const debugBacktrace = expectedChannel === "dev";
const close = closeWindow(powershell);
function launchEnvironment(fixture: Fixture, data: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = isolatedWindowsEnvironment(
    system,
    fixture,
    data,
    webViewCache,
    debugBacktrace,
  );
  if (devProfile) {
    // Only the hosted Dev uninstall scenario checks the product's default profile selection.
    delete env.CATCH_DATA_DIR;
    env.LOCALAPPDATA = process.env.LOCALAPPDATA;
    env.APPDATA = process.env.APPDATA;
  }
  return env;
}
const run = (
  executable: string,
  fixture: Fixture,
  phase: string,
  requireHealth: boolean,
  {
    secondLaunch = false,
    page,
    continuation,
  }: { secondLaunch?: boolean; page?: PageControl; continuation?: (pid: number) => Promise<void> } = {},
) => {
  const data = devProfile ?? join(fixture.home, "data");
  return exerciseApp(executable, data, fixture, join(output, phase), requireHealth, {
    debugBacktrace,
    secondLaunch,
    page,
    closeWindow: close,
    continuation,
    environment: {
      ...launchEnvironment(fixture, data),
      ...(phase === "fresh" ? offline?.environment : {}),
    },
  });
};
let offline: ReturnType<typeof prepareContinuation> | undefined;
const report: Record<string, unknown> = {
  platform: process.platform,
  channel: expectedChannel,
  version: expectedVersion,
  architecture: process.arch,
  fresh: "pending",
  restart: "pending",
  continuation: values["offline-agent"] ? "pending" : "not-requested",
  upgrade: values.previous ? "pending" : "not-requested",
  uninstall: "pending",
};
let failure: unknown;
try {
  const installation = join(scratch, "installed");
  installNsis(powershell, installer, installation);
  const executable = inspectInstallation(powershell, installation, expectedChannel, expectedVersion);
  await exerciseAgents(join(installation, "agents"), join(scratch, "adapter-home"));
  report.adapters = "passed";
  const fresh = prepareFixture(join(scratch, "fresh-home"));
  if (values["offline-agent"])
    offline = prepareContinuation(
      resolve(values["offline-agent"]),
      fresh,
      windowsConversation(powershell),
      join(output, "fresh"),
    );
  await run(executable, fresh, "fresh", true, {
    secondLaunch: true,
    continuation: offline?.exercise,
    page: values["end-content-process"] ? windowsPage(powershell, expectedChannel === "dev") : undefined,
  });
  report.fresh = "passed";
  if (offline) report.continuation = "passed";
  const data = devProfile ?? join(fresh.home, "data");
  const environment = launchEnvironment(fresh, data);
  exerciseCli(join(installation, "bin"), expectedChannel, expectedVersion, fresh, environment);
  await run(executable, retireSource(fresh), "restart", true);
  report.restart = "passed";
  const checkFiles = devProfile && snapshotLibrary(devProfile, scratch);
  report.uninstall = exerciseUninstall(powershell, installation, expectedChannel) ? "passed" : "no-command";
  if (checkFiles) report.markdown = checkFiles(installation, installer);
  if (values.previous) {
    const repository = process.env.GITHUB_REPOSITORY;
    const key = process.env.CATCH_UPDATER_PUBLIC_KEY;
    if (!repository || !key)
      throw new Error("Previous-stable verification requires the GitHub repository and updater public key");
    const previous = await readPrevious(
      stableFeed(repository, "windows-x86_64"),
      "windows-x86_64",
      expectedVersion,
      {
        bootstrap: values.bootstrap,
        firstWindows: values["first-windows"],
      },
    );
    if (!previous) report.upgrade = values["first-windows"] ? firstWindows : firstStable;
    else {
      report.previousVersion = previous.version;
      const setup = await downloadPrevious(previous, scratch, key);
      const upgraded = join(scratch, "upgrade-installed");
      installNsis(powershell, setup, upgraded);
      const old = inspectInstallation(powershell, upgraded, "stable", previous.version);
      const fixture = prepareFixture(join(scratch, "upgrade-home"));
      await run(old, fixture, "previous", false);
      // The in-app updater runs the new installer over the installed one; do the same.
      installNsis(powershell, installer);
      const updated = inspectInstallation(powershell, upgraded, "stable", expectedVersion);
      await run(updated, retireSource(fixture), "upgrade", true);
      report.upgrade = "passed";
    }
  }
} catch (error) {
  failure = error;
}
try {
  rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
} catch (error) {
  failure ??= error;
}
report.result = failure ? "failed" : "passed";
if (failure) report.error = failure instanceof Error ? failure.message : "Smoke test failed";
writeFileSync(join(output, "report.json"), JSON.stringify(report, null, 2) + "\n");
if (failure) throw failure;
