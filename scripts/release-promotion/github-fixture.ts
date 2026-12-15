import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { seal } from "./candidate.ts";
import type { Release } from "./github-publication.ts";
import { publish, withdraw } from "./github-release.ts";
import { dispatch, expected, fixture, smokeReport } from "./test-fixture.ts";
import { packages, targets } from "./targets.ts";

// Ephemeral signatures let the real withdrawal verifier authenticate each simulated installer.
function signer() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const key = publicKey.export({ format: "jwk" }).x!;
  const id = Buffer.alloc(8);
  const encode = (lines: string[]) => Buffer.from(lines.join("\n") + "\n").toString("base64");
  return {
    publicKey: encode([
      "untrusted comment: test",
      Buffer.concat([Buffer.from("Ed"), id, Buffer.from(key, "base64url")]).toString("base64"),
    ]),
    sign(data: Buffer, version: string) {
      const digest = createHash("blake2b512").update(data).digest();
      const signature = sign(null, digest, privateKey);
      const comment = `version:${version}`;
      return encode([
        "untrusted comment: fixture",
        Buffer.concat([Buffer.from("ED"), id, signature]).toString("base64"),
        `trusted comment: ${comment}`,
        sign(null, Buffer.concat([signature, Buffer.from(comment)]), privateKey).toString("base64"),
      ]);
    },
  };
}

export class Repository {
  releases: Release[] = [];
  latest?: Release;
  uploads: string[] = [];
  changes: string[] = [];
  files = new Map<string, Buffer>();
  tags = new Map<string, string>();
  signing = signer();
  repo = expected.repository;
  env = { ...dispatch, GH_TOKEN: "fixture", CATCH_UPDATER_PUBLIC_KEY: this.signing.publicKey };
  failUpload = "";
  missing = "";

  request: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const path = url.pathname.replace(`/repos/${this.repo}/`, "");
    const missing = () => new Response(null, { status: 404 });
    if (url.hostname === "github.com") {
      assert.equal(new Headers(init?.headers).has("Authorization"), false);
      assert.equal(init?.redirect, "manual");
      const prefix = `/${this.repo}/releases/`;
      assert.ok(url.pathname.startsWith(prefix));
      const key = url.pathname
        .slice(prefix.length)
        .replace("latest/download/", `download/${this.latest?.tag_name}/`)
        .slice("download/".length);
      const bytes = this.files.get(key);
      if (!bytes || key === this.missing) return missing();
      return new Response(init?.method === "HEAD" ? null : new Uint8Array(bytes));
    }
    assert.equal(new Headers(init?.headers).get("Authorization"), "Bearer fixture");
    assert.equal(init?.redirect, "error");
    const found = this.releases.find((r) => r.id === Number(path.split("/")[1]));
    if (url.hostname === "uploads.github.com") {
      assert.ok(found?.draft);
      assert.equal(init?.method, "POST");
      const name = url.searchParams.get("name")!;
      if (this.failUpload === name) return new Response(null, { status: 502 });
      assert.ok(!found.assets.some((a) => a.name === name));
      const data = Buffer.from(await (init.body as Blob).arrayBuffer());
      this.files.set(`${found.tag_name}/${name}`, data);
      this.uploads.push(name);
      found.assets.push({
        name,
        state: "uploaded",
        size: data.length,
        digest: `sha256:${createHash("sha256").update(data).digest("hex")}`,
      });
      return Response.json(found.assets.at(-1), { status: 201 });
    }
    assert.equal(url.hostname, "api.github.com");
    if (path === "releases/latest") return this.latest ? Response.json(this.latest) : missing();
    if (path.startsWith("git/matching-refs/"))
      return Response.json([...this.tags.keys()].map((tag) => ({ ref: `refs/tags/${tag}` })));
    if (path.startsWith("commits/refs/tags/"))
      return Response.json({ sha: this.tags.get(path.split("/").at(-1)!) });
    if (path === "releases" && init?.method === "POST") {
      const value = JSON.parse(String(init.body));
      assert.equal(value.draft, true);
      const release = { ...value, id: this.releases.length + 1, assets: [] };
      this.releases.push(release);
      return Response.json(release, { status: 201 });
    }
    if (path === "releases") return Response.json(this.releases);
    if (path.startsWith("releases/tags/")) {
      const release = this.releases.find((r) => r.tag_name === path.split("/").at(-1));
      return release ? Response.json(release) : missing();
    }
    assert.ok(found, `Unknown API request ${path}`);
    if (init?.method === "PATCH") {
      const changes = JSON.parse(String(init.body));
      assert.equal(changes.make_latest, "true");
      if (found.draft) assert.equal(changes.draft, false);
      found.draft = false;
      this.tags.set(found.tag_name, found.target_commitish);
      this.latest = found;
      this.changes.push(found.tag_name);
    }
    return Response.json(found);
  };

  async ship(
    version: string,
    previous: string | null,
    win: string | null | false = previous,
    request = this.request,
  ) {
    const root = await fixture(null);
    try {
      for (const target of targets) {
        const folder = join(root, target);
        if (target === "windows-x86_64" && win === false) {
          rmSync(folder, { recursive: true });
          continue;
        }
        const update = join(folder, packages[target].update);
        writeFileSync(update, `${target} ${version} original update`);
        writeFileSync(update + ".sig", this.signing.sign(readFileSync(update), version));
        const config = join(folder, "release-config.json");
        const body = JSON.parse(readFileSync(config, "utf8"));
        body.version = version;
        body.plugins.updater.pubkey = this.signing.publicKey;
        writeFileSync(config, JSON.stringify(body));
        const predecessor = target === "windows-x86_64" && win !== false ? win : previous;
        writeFileSync(
          join(folder, "smoke-report.json"),
          JSON.stringify({ ...smokeReport(target, predecessor), version }),
        );
        rmSync(join(folder, "candidate.json"));
        await seal(
          folder,
          target,
          { ...expected, version, publicKey: this.signing.publicKey },
          dispatch.CATCH_RELEASE_NOTES,
        );
      }
      await publish(
        root,
        { ...this.env, CATCH_RELEASE_VERSION: version, CATCH_BUILD_WINDOWS: String(win !== false) },
        request,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }

  rollback(cutoff: string) {
    return withdraw({ ...this.env, CATCH_WITHDRAW_TO: cutoff }, this.request);
  }
}
