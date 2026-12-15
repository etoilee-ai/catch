import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { join } from "node:path";

/** Inspect the actual signed executable: ad-hoc runtime enforcement differs between test hosts. */
export function verifyAgentSignatures(agents: string) {
  for (const [name, required] of [
    ["claude-agent-acp", ["com.apple.security.cs.allow-jit"]],
    [
      "codex-node",
      ["com.apple.security.cs.allow-jit", "com.apple.security.cs.allow-unsigned-executable-memory"],
    ],
  ] as const) {
    const binary = join(agents, name);
    execFileSync("/usr/bin/codesign", ["--verify", "--strict", binary], { stdio: "pipe" });
    const signature = spawnSync(
      "/usr/bin/codesign",
      ["--display", "--verbose=4", "--xml", "--entitlements", "-", binary],
      { encoding: "utf8" },
    );
    assert.ifError(signature.error);
    assert.equal(signature.status, 0, signature.stderr);
    const flags = /CodeDirectory .*flags=0x([\da-f]+)/iu.exec(signature.stderr)?.[1];
    assert.ok(flags && (Number.parseInt(flags, 16) & 0x10000) !== 0, `${name} must enable Hardened Runtime`);
    // Missing or invalid entitlement blobs can display no XML while codesign still exits zero.
    assert.ok(signature.stdout.trim(), `${name} has no readable entitlements`);
    const entitlements = JSON.parse(
      execFileSync("/usr/bin/plutil", ["-convert", "json", "-o", "-", "-"], {
        input: signature.stdout,
        encoding: "utf8",
      }),
    ) as Record<string, unknown>;
    for (const key of required) assert.equal(entitlements[key], true, `${name} must grant ${key}`);
  }
}
