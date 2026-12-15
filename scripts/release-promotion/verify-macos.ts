// Verify the staged bytes on both native architectures; never rebuild, sign, staple or run the app.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspectApp, installDmg, installPrevious } from "../release-smoke/package.ts";
import { inputs, verify } from "./candidate.ts";
import { verifyUpdateSignature } from "./minisign.ts";

if (process.platform !== "darwin") throw new Error("Candidate package verification requires macOS");
const [folder, target] = process.argv.slice(2);
const native = process.arch === "arm64" ? "macos-aarch64" : "macos-x86_64";
if (!folder || target !== native) throw new Error("Verify each candidate on its native architecture");
const expected = inputs(process.env);
await verify(folder, native, expected);
const scratch = mkdtempSync(join(tmpdir(), "catch-candidate-verification-"));
const exec = (command: string, args: string[]) =>
  execFileSync(command, args, { timeout: 120_000, stdio: "pipe" });
try {
  const archive = join(folder, "Catch.app.tar.gz");
  const signature = readFileSync(join(folder, "Catch.app.tar.gz.sig"), "utf8");
  await verifyUpdateSignature(archive, signature, expected.publicKey);
  inspectApp(installPrevious(archive, join(scratch, "update")), "stable", expected.version, true);
  const dmg = join(folder, "Catch.dmg");
  exec("/usr/bin/codesign", ["--verify", "--strict", dmg]);
  exec("/usr/bin/xcrun", ["stapler", "validate", dmg]);
  inspectApp(installDmg(dmg, join(scratch, "installer"), "stable"), "stable", expected.version, true);
  // Verification must not mutate the originals that will be published.
  await verify(folder, native, expected);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
