import assert from "node:assert/strict";
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { ensureIdentity, openKeychain } from "./dev-signing.ts";

function codesign(args: string[]) {
  // codesign prints details on stderr; the requirement on stdout.
  return execFileSync("/usr/bin/codesign", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

test(
  "different Catch Dev builds signed with the local identity keep one designated requirement",
  { skip: process.platform !== "darwin" && "needs macOS codesign" },
  () => {
    const dir = mkdtempSync(join(tmpdir(), "catch-dev-signing-test-"));
    try {
      const identity = ensureIdentity(join(dir, "identity"));
      assert.equal(identity.created, true);
      const reused = ensureIdentity(join(dir, "identity"));
      assert.deepEqual(reused, { ...identity, created: false });

      const close = openKeychain(identity);
      const requirements: string[] = [];
      try {
        // Two different programs stand in for two builds of the app from different commits.
        for (const tool of ["/bin/echo", "/bin/cat"]) {
          const program = join(dir, tool.split("/").at(-1)!);
          copyFileSync(tool, program);
          codesign(["--force", "-s", identity.sha1, "-i", "ai.etoilee.catch.dev", program]);
          requirements.push(codesign(["-d", "-r-", program]).trim());
        }
      } finally {
        close();
      }
      assert.equal(requirements[0], requirements[1]);
      assert.match(
        requirements[0]!,
        new RegExp(
          `identifier "ai\\.etoilee\\.catch\\.dev" and certificate leaf = H"${identity.sha1}"`,
          "iu",
        ),
      );
      assert.doesNotMatch(requirements[0]!, /cdhash/u);
      const keychains = execFileSync("/usr/bin/security", ["list-keychains", "-d", "user"], {
        encoding: "utf8",
      });
      assert.doesNotMatch(keychains, /catch-dev-signing-/u);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test("an identity directory it did not complete is never deleted", () => {
  const dir = mkdtempSync(join(tmpdir(), "catch-dev-signing-test-"));
  try {
    const identity = join(dir, "identity");
    mkdirSync(identity);
    writeFileSync(join(identity, "certificate.pem"), "");
    // Another build may be publishing it; removing it would split builds across two certificates.
    assert.throws(() => ensureIdentity(identity), /删除这个目录/u);
    assert.ok(existsSync(join(identity, "certificate.pem")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test(
  "overlapping builds edit the keychain search list one at a time",
  { skip: process.platform !== "darwin" && "needs macOS O_EXLOCK" },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "catch-dev-signing-test-"));
    const module = JSON.stringify(new URL("./dev-signing.ts", import.meta.url).href);
    const lock = JSON.stringify(join(dir, "lock"));
    const edit = (marker: string, then = "") =>
      spawn(process.execPath, [
        "--input-type=module",
        "--eval",
        `import { writeFileSync } from "node:fs";
        import { withSearchListLock } from ${module};
        withSearchListLock(() => { writeFileSync(${JSON.stringify(join(dir, marker))}, ""); ${then} }, ${lock});`,
      ]);
    const children: ChildProcess[] = [];
    try {
      // A build that is killed in the middle of its edit, while holding the lock.
      const killed = edit("killed", "Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);");
      children.push(killed);
      const deadline = Date.now() + 10_000;
      while (!existsSync(join(dir, "killed"))) {
        assert.ok(killed.exitCode === null && Date.now() < deadline, "the first build never took the lock");
        await sleep(20);
      }
      const waiting = edit("waiting");
      children.push(waiting);
      await sleep(500);
      assert.equal(existsSync(join(dir, "waiting")), false, "an edit ran while another held the lock");
      killed.kill("SIGKILL");
      assert.equal(await exited(waiting, 10_000), 0);
      assert.ok(existsSync(join(dir, "waiting")), "a killed build left the lock held");
    } finally {
      // A failed assertion must not leave a child waiting forever and the test run hanging.
      for (const child of children) child.kill("SIGKILL");
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

/** The child's exit code, failing instead of hanging when it does not exit in time. */
async function exited(child: ChildProcess, ms: number) {
  if (child.exitCode !== null) return child.exitCode;
  const [code] = await Promise.race([
    once(child, "exit"),
    // Unreferenced: a child that hangs keeps the process alive on its own, one that exited must not wait.
    sleep(ms, undefined, { ref: false }).then(() => assert.fail(`the child did not exit within ${ms} ms`)),
  ]);
  return code as number | null;
}
