import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { download } from "./download.ts";

async function serve(respond: (response: ServerResponse) => void, run: (url: string) => Promise<void>) {
  const open = new Set<ServerResponse>();
  const server = createServer((_, response) => {
    open.add(response);
    respond(response);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const dir = mkdtempSync(join(tmpdir(), "catch-download-"));
  try {
    await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}/${encodeURIComponent(dir)}`);
  } finally {
    for (const response of open) response.destroy();
    await new Promise((resolve) => server.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  }
}

const target = (url: string) => join(decodeURIComponent(new URL(url).pathname.slice(1)), "archive");

test("a download that stops sending gives up after the stall limit, not the total limit", async () => {
  await serve(
    (response) => {
      response.writeHead(200);
      response.write("first bytes");
    },
    async (url) => {
      const started = Date.now();
      await assert.rejects(
        download(url, target(url), { stallMs: 100, totalMs: 60_000 }),
        /no data for 0.1 s/,
      );
      assert.ok(Date.now() - started < 5_000, "pnpm dev must not wait minutes for a stalled adapter");
    },
  );
});

test("a slow download that keeps sending finishes past the stall limit", async () => {
  await serve(
    (response) => {
      response.writeHead(200);
      let sent = 0;
      const tick = setInterval(() => {
        response.write("x");
        if (++sent === 5) {
          clearInterval(tick);
          response.end();
        }
      }, 50);
    },
    async (url) => {
      await download(url, target(url), { stallMs: 150, totalMs: 60_000 });
      assert.equal(readFileSync(target(url), "utf8"), "xxxxx");
    },
  );
});
