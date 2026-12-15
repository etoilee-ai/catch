import assert from "node:assert/strict";
import test from "node:test";
import { previousManifest, readPrevious, stableFeed } from "./previous.ts";

const feed = stableFeed("example/catch", "macos-aarch64");
const manifest = {
  version: "1.0.0",
  platforms: {
    "darwin-aarch64": {
      url: "https://github.com/example/catch/releases/download/v1.0.0/Catch-v1.0.0-macos-aarch64.app.tar.gz",
      signature: "test-signature",
    },
  },
};
const windows = {
  url: "https://github.com/example/catch/releases/download/v1.0.0/Catch-v1.0.0-Windows-x86_64-setup.exe",
  signature: "test-signature",
};

test("only an explicit first-release bootstrap can skip a missing stable feed", async () => {
  const missing: typeof fetch = async () => new Response(null, { status: 404 });
  const bootstrap = { bootstrap: true };
  assert.equal(await readPrevious(feed, "macos-aarch64", "1.0.1", bootstrap, missing), null);
  await assert.rejects(readPrevious(feed, "macos-aarch64", "1.0.1", {}, missing), /HTTP 404/);
  assert.equal(await readPrevious(feed, "windows-x86_64", "1.0.1", { firstWindows: true }, missing), null);
  await assert.rejects(
    readPrevious(feed, "macos-aarch64", "1.0.1", { firstWindows: true }, missing),
    /HTTP 404/,
  );
  const unavailable: typeof fetch = async () => new Response(null, { status: 503 });
  await assert.rejects(readPrevious(feed, "macos-aarch64", "1.0.1", bootstrap, unavailable), /HTTP 503/);
  const networkFailure: typeof fetch = async () => {
    throw new Error("fixture TLS failure");
  };
  await assert.rejects(
    readPrevious(feed, "macos-aarch64", "1.0.1", bootstrap, networkFailure),
    /TLS failure/,
  );
  const found: typeof fetch = async () => Response.json(manifest);
  assert.equal((await readPrevious(feed, "macos-aarch64", "1.0.1", bootstrap, found))?.version, "1.0.0");
});

test("bootstrap flags never excuse an existing platform feed with no signed update", async () => {
  const found: typeof fetch = async () => Response.json(manifest);
  for (const options of [{}, { bootstrap: true }, { firstWindows: true }])
    await assert.rejects(
      readPrevious(feed, "windows-x86_64", "1.0.1", options, found),
      /missing the architecture/,
    );
  const listed: typeof fetch = async () =>
    Response.json({ ...manifest, platforms: { "windows-x86_64": windows } });
  const previous = await readPrevious(feed, "windows-x86_64", "1.0.1", { firstWindows: true }, listed);
  assert.equal(previous?.url.href, windows.url);
});

test("the predecessor cannot come from a legacy internal feed, another repository, another target or a newer version", () => {
  assert.equal(previousManifest(manifest, feed, "macos-aarch64", "1.0.1").version, "1.0.0");
  for (const url of [
    "https://evil.example/Catch.app.tar.gz",
    "https://github.com/example/other/releases/download/v1.0.0/Catch-v1.0.0-macos-aarch64.app.tar.gz",
    "https://github.com/example/catch/releases/download/v1.0.0/Catch-v1.0.0-macos-aarch64.app.tar.gz?token=hidden",
    "https://github.com/example/catch/releases/download/v1.0.0/Catch-v1.0.0-macos-x86_64.app.tar.gz",
  ])
    assert.throws(
      () =>
        previousManifest(
          { ...manifest, platforms: { "darwin-aarch64": { url, signature: "test" } } },
          feed,
          "macos-aarch64",
          "1.0.1",
        ),
      /exact signed GitHub asset/,
    );
  for (const url of [
    "https://github.com/example/catch/releases/download/v1.0.1/Catch-v1.0.0-Windows-x86_64-setup.exe",
    "https://github.com/example/catch/releases/download/v1.0.0/Catch-v1.0.0-macos-aarch64.app.tar.gz",
  ])
    assert.throws(
      () =>
        previousManifest(
          { ...manifest, platforms: { "windows-x86_64": { url, signature: "test" } } },
          feed,
          "windows-x86_64",
          "1.0.1",
        ),
      /exact signed GitHub asset/,
    );
  assert.throws(() => previousManifest(manifest, feed, "macos-aarch64", "1.0.0"), /newer/);
  assert.throws(() => previousManifest(manifest, feed, "macos-x86_64", "1.0.1"), /architecture/);
  assert.throws(() => stableFeed("http://downloads.example.com/", "macos-aarch64"), /repository/);
  assert.throws(
    () => stableFeed("https://name:secret@downloads.example.com/", "macos-aarch64"),
    /repository/,
  );
});
