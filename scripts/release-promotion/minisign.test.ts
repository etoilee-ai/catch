import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { verifyUpdateSignature } from "./minisign.ts";

// Made with `tauri signer generate` and `tauri signer sign` (Tauri CLI 2.12.6) on a throwaway key.
const content = "hello catch update\n";
const key =
  "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDVDQTA5QTkyOTQ3MUE2MkUKUldRdXBuR1VrcHFnWE9BZDRuNDlid1JGS2dEYkNMRHJJK1JDTHJCWWRiWmVPNDVpVU0yRWkxOFEK";
const signature =
  "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVRdXBuR1VrcHFnWE5OcEV6NXhOWjNEb3F2dEhuU1pVdDFpSExya1oyUU80Tjk2MnpkWXJhMFBkWnVTWmViYTJmNmZlY3ZsYkxUQTJJSy95QzZac2puNWxtVDVZdkVVNGdjPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzk1NTc1NzUxCWZpbGU6ZmlsZS5iaW4KWk9FdDNaNUhhKzFNWlZlRjQzVzlVTEdJcm5zL0xYZVlreUkxNmNWZFhKQnlhNmpxb25LVTFHOHBDUFUwWVFnb1VvYTNkbldYbVVieTVLblZoYUdKQnc9PQo=";
const otherKey =
  "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDQ3OUIxRTg2NEM3N0RFNEYKUldSUDNuZE1oaDZiUitZZmpUQUlHekxGYXo4TzdPUHd0NUc3S1RkT1hRZ0N4QjBBbXVoeVJpdFYK";

const lines = (encoded: string) => Buffer.from(encoded, "base64").toString("utf8").split("\n");
const encode = (text: string[]) => Buffer.from(text.join("\n")).toString("base64");

test("an update passes only with Tauri's signature of its exact bytes by the configured key", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "catch-minisign-"));
  try {
    const file = join(scratch, "update");
    writeFileSync(file, content);
    await verifyUpdateSignature(file, signature, key);
    await assert.rejects(verifyUpdateSignature(file, signature, otherKey), /another updater key/);

    const original = lines(signature);
    const trusted = [...original];
    trusted[2] = "trusted comment: timestamp:1795575751\tfile:other.bin";
    await assert.rejects(verifyUpdateSignature(file, encode(trusted), key), /trusted comment/);
    // The unhashed algorithm is what minisign signs without -H; Tauri never produces it.
    const legacy = [...original];
    const body = Buffer.from(legacy[1], "base64");
    body[1] = "d".charCodeAt(0);
    legacy[1] = body.toString("base64");
    await assert.rejects(verifyUpdateSignature(file, encode(legacy), key), /\(ED\)/);
    await assert.rejects(verifyUpdateSignature(file, "not base64!", key), /Invalid base64/);

    writeFileSync(file, content.toUpperCase());
    await assert.rejects(verifyUpdateSignature(file, signature, key), /does not match the file/);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});
