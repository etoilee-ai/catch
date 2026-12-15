import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { version } from "./previous.ts";

/** Tauri rejects a macOS executable with any symlink component, including the system /var. */
export function createScratch(parent = tmpdir()) {
  return realpathSync(mkdtempSync(join(parent, "catch-package-smoke-")));
}

export type Channel = "dev" | "nightly" | "stable";
export function parseChannel(value: string): Channel {
  if (!["dev", "nightly", "stable"].includes(value)) throw new Error("Unknown app channel");
  return value as Channel;
}
export function productName(channel: Channel) {
  return channel === "stable" ? "Catch" : `Catch ${channel[0].toUpperCase()}${channel.slice(1)}`;
}
export function appName(channel: Channel) {
  return `${productName(channel)}.app`;
}

const exec = (file: string, args: string[]) =>
  execFileSync(file, args, { timeout: 60_000, encoding: "utf8", stdio: "pipe" }).trim();
function plist(app: string, key: string) {
  return exec("/usr/libexec/PlistBuddy", ["-c", `Print ${key}`, join(app, "Contents", "Info.plist")]);
}

export function inspectApp(app: string, channel: Channel, expected: string, signed: boolean) {
  assert.equal(basename(app), appName(channel));
  assert.equal(
    plist(app, "CFBundleIdentifier"),
    `ai.etoilee.catch${channel === "stable" ? "" : `.${channel}`}`,
  );
  assert.equal(plist(app, "CFBundleShortVersionString"), version(expected));
  const name = plist(app, "CFBundleExecutable");
  assert.ok(name && basename(name) === name && name !== "." && name !== "..");
  assert.ok(
    !existsSync(join(app, "Contents", "MacOS", "export-bindings")),
    "The bindings exporter must not ship",
  );
  const executable = join(app, "Contents", "MacOS", name);
  const native = process.arch === "arm64" ? "arm64" : "x86_64";
  assert.ok(
    exec("/usr/bin/lipo", ["-archs", executable]).split(/\s+/u).includes(native),
    "The package cannot run on this native architecture",
  );
  if (signed) {
    exec("/usr/bin/codesign", ["--verify", "--deep", "--strict", app]);
    exec("/usr/sbin/spctl", ["--assess", "--type", "execute", "--verbose=2", app]);
  }
  return executable;
}

/** Copy the app out of the actual read-only DMG, as an installation would. */
export function installDmg(dmg: string, destination: string, expected: Channel) {
  const mount = join(destination, "mount");
  mkdirSync(mount, { recursive: true });
  exec("/usr/bin/hdiutil", ["attach", "-readonly", "-nobrowse", "-mountpoint", mount, dmg]);
  try {
    const app = join(destination, appName(expected));
    exec("/usr/bin/ditto", [join(mount, appName(expected)), app]);
    return app;
  } finally {
    exec("/usr/bin/hdiutil", ["detach", mount]);
  }
}

export function installApp(source: string, destination: string, expected: Channel) {
  mkdirSync(destination, { recursive: true });
  const app = join(destination, appName(expected));
  exec("/usr/bin/ditto", [source, app]);
  return app;
}

/** Called only after the updater signature of the original stable update archive is verified. */
export function installPrevious(archive: string, destination: string) {
  const names = exec("/usr/bin/tar", ["-tzf", archive]).split("\n");
  assert.ok(
    names.length &&
      names.every((name) => {
        const clean = name.replace(/^\.\//u, "");
        return (clean === "Catch.app" || clean.startsWith("Catch.app/")) && !clean.split("/").includes("..");
      }),
    "The previous archive must contain only the stable app",
  );
  mkdirSync(destination, { recursive: true });
  exec("/usr/bin/tar", ["-xzf", archive, "-C", destination]);
  return join(destination, "Catch.app");
}
