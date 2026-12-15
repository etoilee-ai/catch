import assert from "node:assert/strict";
import test from "node:test";
import { detectPlatform, macArchitecture, releaseFor } from "../src/downloads/release.ts";

test("mobile and iPad desktop mode never receive a desktop installer", () => {
  assert.equal(detectPlatform("Mozilla iPhone Mac OS X", "iPhone", 5), "mobile");
  assert.equal(detectPlatform("Mozilla Android Linux", "Linux armv8", 5), "mobile");
  assert.equal(detectPlatform("Mozilla Macintosh Intel Mac OS X", "MacIntel", 5), "mobile");
  assert.equal(detectPlatform("Windows Phone", "Win32", 5), "mobile");
});

test("desktop platforms are detected without pretending Linux is supported", () => {
  assert.equal(detectPlatform("Mozilla Macintosh Intel Mac OS X", "MacIntel", 0), "mac");
  assert.equal(detectPlatform("Mozilla Windows NT 10.0", "Win32", 0), "windows");
  assert.equal(detectPlatform("Mozilla Linux x86_64", "Linux x86_64", 0), "unknown");
  assert.equal(detectPlatform("", "", 0), "unknown");
});

test("only explicit 64-bit client hints choose a Mac architecture", () => {
  assert.equal(macArchitecture("arm", "64"), "arm64");
  assert.equal(macArchitecture("x86", "64"), "x64");
  for (const [architecture, bitness] of [
    [undefined, undefined],
    ["x86", "32"],
    ["arm", undefined],
    ["unknown", "64"],
  ]) {
    assert.equal(macArchitecture(architecture, bitness), null);
  }
});

test("the website uses the GitHub release tag and installer names of a single version", () => {
  const release = releaseFor("0.2.0")!;
  const tag = `v${release.version}`;
  const prefix = `https://github.com/etoilee-ai/catch/releases/download/${tag}/Catch-${tag}-`;
  assert.equal(releaseFor("0.2.0", false)?.windows, null);
  assert.equal(release.mac.arm64, prefix + "macOS-aarch64.dmg");
  assert.equal(release.mac.x64, prefix + "macOS-x86_64.dmg");
  assert.equal(release.windows, prefix + "Windows-x86_64-setup.exe");
});

test("only a configured stable version enables installer links", () => {
  assert.equal(releaseFor(), null);
  for (const invalid of ["0.2.0-internal", "0.1.1-rc", "v0.1.1", "../other", "0.1.01"]) {
    assert.throws(() => releaseFor(invalid));
  }
});
