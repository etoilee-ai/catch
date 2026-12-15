import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { assertSourcesUnchanged, verifyProfile, type Fixture } from "./fixtures.ts";

const healthy = ["runtime.started", "sync.synced", "ui.ready", "ui.responsive"];
type Offsets = Map<string, number>;
function logs(data: string) {
  try {
    return readdirSync(join(data, "logs"))
      .filter((name) => /^catch-\d{4}-\d{2}-\d{2}\.log$/u.test(name))
      .map((name) => join(data, "logs", name));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

export function logOffsets(data: string): Offsets {
  return new Map(logs(data).map((path) => [path, statSync(path).size]));
}

/**
 * The latest time of each code recorded since `offsets`. Any error fails, except the content
 * process end that the test caused itself when `ended` is set.
 */
function observe(data: string, offsets: Offsets, ended: boolean) {
  const observed = new Map<string, number>();
  for (const path of logs(data)) {
    const contents = readFileSync(path);
    assert.ok(contents.length <= 1_048_576, "A runtime log exceeded its size limit");
    const from = offsets.get(path) ?? 0;
    assert.ok(contents.length >= from, "A runtime log was truncated during the smoke run");
    const lines = contents.subarray(from).toString("utf8").split("\n");
    // The app may be appending the last line while this read-only probe runs.
    for (const line of lines.slice(0, -1)) {
      const match =
        /^(\d+) (INFO|ERROR) ([a-z_.]+)(?: (?:cause|agent|stage|page|panic_at|timing)=[A-Za-z0-9_./:,-]+)*$/u.exec(
          line,
        );
      assert.ok(match, "Malformed runtime health record");
      if (!(ended && match[3] === "ui.process_ended"))
        assert.equal(match[2], "INFO", `The app recorded ${match[3]}`);
      observed.set(match[3], Math.max(Number(match[1]), observed.get(match[3]) ?? 0));
    }
  }
  return observed;
}

/** Only the current launch counts; a previous launch cannot satisfy an upgrade's health gate. */
export function readHealth(data: string, offsets: Offsets, ended = false) {
  const observed = observe(data, offsets, ended);
  return healthy.every((code) => observed.has(code));
}

/**
 * What the shell's recovery dialog says in each UI language: the page hands it these words
 * (`apps/desktop/ui/src/app/recovery-text.ts`). The shell's own words, before any page has loaded,
 * are the English ones, so only a Chinese dialog shows that the words came from the page.
 */
export const recoveryDialog = {
  zh: { title: "Catch 的页面接连意外停止", reload: "重新加载", quit: "退出 Catch" },
  en: { title: "Catch's page stopped unexpectedly several times", reload: "Reload", quit: "Quit Catch" },
};

/** How the smoke test reaches an app's page content process and the shell's recovery dialog. */
export interface PageControl {
  /** Whether the debug app records each page's ready event within the same minute. */
  logsEachReady?: boolean;
  /** The words of the recovery dialog in the language the page runs in. */
  dialog: (typeof recoveryDialog)["zh"];
  /** Ends the app's page content processes; false when none is running, as while it asks. */
  endContent(pid: number): boolean;
  /**
   * `found` when the recovery dialog, with its title and both buttons, is on the app's window;
   * otherwise what the app's windows show instead.
   */
  look(pid: number): string;
  /** Presses one of the recovery dialog's buttons. */
  press(pid: number, button: string): void;
}

/**
 * Waits until the page's last `ui.ready` is a minute old: the log keeps one record of a code per
 * minute, so a reloaded page's `ui.ready` is only written after that.
 */
async function readyMinuteOld(data: string, offsets: Offsets, ended: boolean) {
  const ready = (await readLog(() => observe(data, offsets, ended))).get("ui.ready");
  assert.ok(ready !== undefined, "The page must be ready before it is reloaded");
  await delay(Math.max(0, ready + 61_000 - Date.now()));
}

async function reloaded(data: string, since: Offsets, codes: string[], after: string) {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    const observed = await readLog(() => observe(data, since, true));
    if (codes.every((code) => observed.has(code))) return;
    await delay(200);
  }
  throw new Error(`The app did not reload its page within 60 seconds after ${after}`);
}

/** Ends the page until the shell stops reloading it and asks instead. */
async function askAfterEndings(page: PageControl, child: ChildProcess, pid: number) {
  const deadline = Date.now() + 90_000;
  let endings = 0;
  let seen = "";
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null)
      throw new Error(
        `The app exited (${child.exitCode ?? child.signalCode}) after its page ended ${endings} times, instead of asking what to do`,
      );
    seen = page.look(pid);
    if (seen === "found") return;
    if (page.endContent(pid)) endings++;
    await delay(1_000);
  }
  throw new Error(`The app did not ask what to do after its page ended ${endings} times; it showed ${seen}`);
}

/**
 * One ending of the content process is reloaded on its own. A page that keeps ending makes the
 * shell ask instead, and choosing to reload brings the page back.
 */
async function recoverPage(
  data: string,
  offsets: Offsets,
  page: PageControl,
  child: ChildProcess,
  pid: number,
) {
  if (!page.logsEachReady) await readyMinuteOld(data, offsets, false);
  let since = logOffsets(data);
  assert.ok(page.endContent(pid), "The app has no page content process to end");
  await reloaded(data, since, ["ui.process_ended", "ui.ready"], "its content process ended");
  await askAfterEndings(page, child, pid);
  if (!page.logsEachReady) await readyMinuteOld(data, offsets, true);
  since = logOffsets(data);
  page.press(pid, page.dialog.reload);
  await reloaded(data, since, ["ui.ready"], `choosing ${page.dialog.reload}`);
  assert.notEqual(page.look(pid), "found", "The recovery dialog stayed open after the page reloaded");
}

/** Choosing to quit in the recovery dialog ends Catch cleanly. */
async function quitFromDialog(page: PageControl, child: ChildProcess, pid: number, ended: Promise<void>) {
  await askAfterEndings(page, child, pid);
  page.press(pid, page.dialog.quit);
  // Quitting first stops conversations and sync, which the shell allows 15 seconds.
  const exited = await Promise.race([ended.then(() => true), delay(20_000, false, { ref: false })]);
  assert.ok(exited, `The app kept running after choosing ${page.dialog.quit}`);
  assert.equal(child.exitCode, 0, `The app must exit cleanly after choosing ${page.dialog.quit}`);
}

/** Windows can briefly lock the log file while appending an event. */
function lockedForAppend(error: unknown) {
  const code = (error as NodeJS.ErrnoException).code;
  return process.platform === "win32" && (code === "EACCES" || code === "EBUSY" || code === "EPERM");
}

async function readLog<T>(read: () => T) {
  for (let attempt = 1; ; attempt++) {
    try {
      return read();
    } catch (error) {
      if (attempt === 50 || !lockedForAppend(error)) throw error;
      await delay(200);
    }
  }
}

export function isolatedEnvironment(home: string, data: string, debugBacktrace = false) {
  const temporary = join(home, "tmp");
  mkdirSync(temporary, { recursive: true });
  return {
    PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
    HOME: home,
    CFFIXED_USER_HOME: home,
    CATCH_DATA_DIR: data,
    // A smoke run is not a user: its startup errors must never reach the product's statistics.
    CATCH_TELEMETRY: "0",
    CLAUDE_CONFIG_DIR: join(home, ".claude"),
    CODEX_HOME: join(home, ".codex"),
    XDG_CONFIG_HOME: join(home, ".config"),
    XDG_CACHE_HOME: join(home, ".cache"),
    XDG_DATA_HOME: join(home, ".local", "share"),
    TMPDIR: temporary,
    LANG: "en_US.UTF-8",
    ...(debugBacktrace ? { CATCH_SMOKE_BACKTRACE: "1" } : {}),
  };
}

async function stop(child: ChildProcess, ended: Promise<void>, closeWindow?: (pid: number) => void) {
  const pid = child.pid;
  if (pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  try {
    if (closeWindow) closeWindow(pid);
    else child.kill("SIGTERM");
  } catch (error) {
    child.kill("SIGKILL");
    await ended;
    throw error;
  }
  let timedOut = false;
  await Promise.race([ended, delay(10_000, undefined, { ref: false }).then(() => (timedOut = true))]);
  if (timedOut && child.exitCode === null && child.signalCode === null) {
    child.kill("SIGKILL");
    await ended;
    throw new Error("The packaged app did not stop within ten seconds");
  }
}

/**
 * A later launch on the same profile hands over to the running app and exits, and the running app
 * keeps going. A launch on another profile opens beside it.
 */
async function launchAgain(
  executable: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
  running: ChildProcess,
  other: string,
  closeWindow?: (pid: number) => void,
) {
  const second = spawn(executable, [], { cwd, env, stdio: "ignore" });
  const ended = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
    second.once("error", reject);
    second.once("exit", (code, signal) => resolve({ code, signal }));
  });
  const exited = await Promise.race([ended, delay(30_000, undefined, { ref: false })]);
  if (!exited) {
    second.kill("SIGKILL");
    await ended;
    throw new Error("A second launch kept running beside the app instead of handing over to it");
  }
  assert.deepEqual(exited, { code: 0, signal: null }, "A second launch must exit cleanly");
  assert.ok(
    running.exitCode === null && running.signalCode === null,
    "The running app stopped when it was launched again",
  );

  const beside = spawn(executable, [], { cwd, env: { ...env, CATCH_DATA_DIR: other }, stdio: "ignore" });
  let failure: Error | undefined;
  const besideEnded = new Promise<void>((resolve) => {
    beside.once("error", (error) => {
      failure = error;
      resolve();
    });
    beside.once("exit", () => resolve());
  });
  try {
    const deadline = Date.now() + 60_000;
    for (;;) {
      if (failure) throw failure;
      if (beside.exitCode !== null || beside.signalCode !== null)
        throw new Error("A launch on another profile exited instead of opening beside the app");
      try {
        if (readHealth(other, new Map())) break;
      } catch (error) {
        if (!lockedForAppend(error)) throw error;
      }
      if (Date.now() > deadline) throw new Error("A launch on another profile did not open in 60 seconds");
      await delay(200);
    }
  } finally {
    await stop(beside, besideEnded, closeWindow);
  }
}

export async function exerciseApp(
  executable: string,
  data: string,
  fixture: Fixture,
  output: string,
  requireHealth: boolean,
  {
    debugBacktrace = false,
    launchArguments = [],
    environment,
    closeWindow,
    page,
    secondLaunch = false,
    continuation,
    show,
  }: {
    debugBacktrace?: boolean;
    launchArguments?: string[];
    environment?: NodeJS.ProcessEnv;
    closeWindow?: (pid: number) => void;
    /** Ends the page's content process and answers the shell's recovery dialog; the app quits. */
    page?: PageControl;
    secondLaunch?: boolean;
    continuation?: (pid: number) => Promise<void>;
    show?: (pid: number) => Promise<void>;
  } = {},
) {
  mkdirSync(output, { recursive: true });
  const offsets = logOffsets(data);
  const env = {
    ...(environment ?? isolatedEnvironment(fixture.home, data, debugBacktrace)),
    ...(page?.logsEachReady ? { CATCH_SMOKE_LOG_UI_READY: "1" } : {}),
  };
  const child = spawn(executable, launchArguments, {
    cwd: fixture.project,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let failure: Error | undefined;
  const ended = new Promise<void>((resolve) => {
    child.once("error", (error) => {
      failure = error;
      resolve();
    });
    child.once("exit", () => resolve());
  });
  const chunks: Buffer[] = [];
  let bytes = 0;
  const capture = (chunk: Buffer) => {
    if (bytes < 262_144) chunks.push(chunk.subarray(0, 262_144 - bytes));
    bytes += chunk.length;
  };
  child.stdout!.on("data", capture);
  child.stderr!.on("data", capture);
  let succeeded = false;
  let quit = false;
  let outcome: unknown;
  try {
    if (show && child.pid !== undefined) await show(child.pid);
    const deadline = Date.now() + 60_000;
    let probe: unknown;
    while (Date.now() < deadline) {
      if (failure) throw failure;
      if (child.exitCode !== null || child.signalCode !== null)
        throw new Error(
          `The packaged app exited before becoming healthy (${child.exitCode ?? child.signalCode})`,
        );
      // Health errors fail immediately; a partially written database is retried until the deadline.
      let ready: boolean;
      try {
        ready = !requireHealth || readHealth(data, offsets);
      } catch (error) {
        if (!lockedForAppend(error)) throw error;
        probe = error;
        await delay(200);
        continue;
      }
      try {
        verifyProfile(data, fixture);
        probe = undefined;
        if (ready) {
          succeeded = true;
          break;
        }
      } catch (error) {
        probe = error;
      }
      await delay(200);
    }
    if (!succeeded)
      throw new Error("The packaged app did not finish indexing and render responsively in 60 seconds", {
        cause: probe,
      });
    const pid = child.pid;
    if (continuation && pid !== undefined) {
      await continuation(pid);
      if (requireHealth)
        assert.ok(await readLog(() => readHealth(data, offsets)), "Continuation must leave the app healthy");
    }
    // Recovery runs before the second launch, whose app on another profile starts WebKit content
    // processes the macOS runner cannot tell apart from this app's. Quitting from the dialog ends
    // the app, so it comes last, once the other app and its content processes have ended.
    if (page && pid !== undefined) await recoverPage(data, offsets, page, child, pid);
    if (secondLaunch)
      await launchAgain(
        executable,
        fixture.project,
        env,
        child,
        join(fixture.home, "other-profile"),
        closeWindow,
      );
    if (page && pid !== undefined) {
      await quitFromDialog(page, child, pid, ended);
      quit = true;
    }
  } catch (error) {
    outcome = error;
  }
  try {
    captureDesktop(output);
    if (succeeded && !quit && (child.exitCode !== null || child.signalCode !== null))
      throw new Error("The packaged app exited before the smoke test stopped it");
    await stop(child, ended, closeWindow);
    // Only a successful live read is eligible for the durable-state check. Preserve the actual
    // startup/renderer failure instead of replacing it with a secondary incomplete DB error.
    if (succeeded) {
      verifyProfile(data, fixture);
      if (requireHealth)
        assert.ok(readHealth(data, offsets, page !== undefined), "This launch never became healthy");
    }
  } catch (error) {
    outcome ??= error;
  }
  try {
    writeFileSync(join(output, "process.log"), Buffer.concat(chunks));
    for (const path of logs(data)) writeFileSync(join(output, basename(path)), readFileSync(path));
    assertSourcesUnchanged(fixture);
  } catch (error) {
    outcome ??= error;
  }
  if (outcome !== undefined) {
    // Only the explicitly opted-in isolated debug app can expose this bounded test output in CI.
    if (debugBacktrace) process.stderr.write(Buffer.concat(chunks));
    throw outcome;
  }
}

function captureDesktop(output: string) {
  if (process.platform === "darwin") {
    try {
      execFileSync("/usr/sbin/screencapture", ["-x", join(output, "desktop.png")], {
        timeout: 10_000,
        stdio: "pipe",
      });
    } catch {
      /* Evidence only; some hosted runners have no screenshot service. */
    }
  }
}
