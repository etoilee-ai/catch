import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { exerciseAgents } from "./agent-package.ts";
import { verifyAgentSignatures } from "./agent-signatures.ts";

test(
  "release-signed pinned adapters carry runtime permissions and initialize; removing JIT is caught",
  {
    skip:
      process.platform !== "darwin" || !process.env.CATCH_SMOKE_AGENTS
        ? "needs macOS and CATCH_SMOKE_AGENTS pointing at the packaged pinned adapters"
        : false,
  },
  async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "catch-hardened-agents-")));
    try {
      for (const file of ["claude-agent-acp", "codex-node", "codex-acp.mjs"])
        copyFileSync(join(process.env.CATCH_SMOKE_AGENTS!, file), join(root, file));
      execFileSync(
        "/bin/bash",
        [fileURLToPath(new URL("../sign-macos-agents.sh", import.meta.url)), root, "-"],
        { stdio: "pipe" },
      );
      verifyAgentSignatures(root);
      await exerciseAgents(root, join(root, "profiles"));
      // Inspect the real signature; permissive CI hosts may still run a binary without JIT permission.
      const empty = join(root, "empty.plist");
      writeFileSync(empty, '<?xml version="1.0"?><plist version="1.0"><dict/></plist>');
      execFileSync("/usr/bin/codesign", [
        "--force",
        "--sign",
        "-",
        "--options",
        "runtime",
        "--entitlements",
        empty,
        join(root, "claude-agent-acp"),
      ]);
      assert.throws(() => verifyAgentSignatures(root), /must grant com.apple.security.cs.allow-jit/u);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);
