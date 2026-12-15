// Verify the staged Windows bytes on Windows; never rebuild or sign. The installer carries no
// Authenticode signature, so the updater signature is what binds it to the release key.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { hostedWindows, inspectInstallation, installNsis } from "../release-smoke/windows-package.ts";
import { inputs, verify } from "./candidate.ts";
import { verifyUpdateSignature } from "./minisign.ts";

const { runnerTemp, powershell } = hostedWindows();
const [folder, target] = process.argv.slice(2);
if (!folder || target !== "windows-x86_64")
  throw new Error("Usage: verify-windows.ts <folder> windows-x86_64");
const expected = inputs(process.env);
await verify(folder, target, expected);
const scratch = mkdtempSync(join(runnerTemp, "catch-candidate-verification-"));
try {
  const installer = join(folder, "Catch-setup.exe");
  await verifyUpdateSignature(installer, readFileSync(`${installer}.sig`, "utf8"), expected.publicKey);
  const installation = join(scratch, "installed");
  installNsis(powershell, installer, installation);
  inspectInstallation(powershell, installation, "stable", expected.version);
  // Verification must not mutate the originals that will be published.
  await verify(folder, target, expected);
} finally {
  rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
