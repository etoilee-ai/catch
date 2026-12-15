// Build the stable NSIS installer with the configuration `release.mjs configure` writes,
// the counterpart of sign-macos-release.sh. Tauri signs the installer for its updater (the `.sig`
// beside it), which installed apps verify before running it. The installer has no Authenticode
// signature: Windows shows a SmartScreen warning on its first install.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { verifyUpdateSignature } from "./release-promotion/minisign.ts";

const { env } = process;
if (process.platform !== "win32") throw new Error("The Windows installer is built on Windows");
for (const name of ["TAURI_SIGNING_PRIVATE_KEY", "CATCH_UPDATER_PUBLIC_KEY", "RUNNER_TEMP"])
  if (!env[name]?.trim()) throw new Error(`Missing ${name} in the release environment`);
const target = "x86_64-pc-windows-msvc";
const temporary = mkdtempSync(join(env.RUNNER_TEMP!, "catch-windows-build-"));
try {
  const config = join(temporary, "release.json");
  const node = (args: string[], extra: NodeJS.ProcessEnv = {}) =>
    execFileSync(process.execPath, args, { stdio: "inherit", env: { ...env, ...extra } });
  node(["scripts/release.mjs", "configure", config]);
  const { productName, version } = JSON.parse(readFileSync(config, "utf8")) as {
    productName: string;
    version: string;
  };
  // Never include an installer left over from a previous build.
  const bundle = join("target", target, "release", "bundle", "nsis");
  rmSync(bundle, { recursive: true, force: true });
  // The release configuration leaves out the build hook that stages the CLI elsewhere.
  node(["scripts/bundle-cli.ts"], { CATCH_CARGO_TARGET: target });
  const build = ["build", "--ci", "--config", config, "--target", target, "--bundles", "nsis"];
  node(["scripts/tauri.mjs", ...build, "--", "--locked"], { VITE_CATCH_UPDATES: "1" });
  const installer = `${productName}_${version}_x64-setup.exe`;
  const built = readdirSync(bundle).filter((name) => name.endsWith(".exe"));
  if (JSON.stringify(built) !== JSON.stringify([installer]))
    throw new Error(`Expected one installer, ${installer}; found: ${built.join(", ") || "none"}`);
  const signature = readFileSync(join(bundle, `${installer}.sig`), "utf8");
  // The release key must match the key installed apps carry, or no install could take this update.
  await verifyUpdateSignature(join(bundle, installer), signature, env.CATCH_UPDATER_PUBLIC_KEY!);

  const output = env.CATCH_RELEASE_OUTPUT ?? join(env.RUNNER_TEMP!, "catch-windows");
  mkdirSync(output, { recursive: true });
  copyFileSync(join(bundle, installer), join(output, "Catch-setup.exe"));
  copyFileSync(join(bundle, `${installer}.sig`), join(output, "Catch-setup.exe.sig"));
  copyFileSync(config, join(output, "release-config.json"));
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
