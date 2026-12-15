import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { chmod, mkdir, writeFile } from "node:fs/promises";

const assets = JSON.parse(process.env.ACP_ASSETS ?? "null") as Record<
  string,
  { name: string; url: string; sha256: string }
>;
await mkdir("/opt/catch-acp", { recursive: true });
for (const name of ["claude", "codex"]) {
  const asset = assets?.[name];
  if (!asset || !/^https:\/\//u.test(asset.url) || !/^[a-f0-9]{64}$/u.test(asset.sha256))
    throw new Error(`missing reviewed ACP asset: ${name}`);
  const response = await fetch(asset.url, { signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw new Error(`ACP asset download failed: ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (createHash("sha256").update(bytes).digest("hex") !== asset.sha256)
    throw new Error(`ACP checksum mismatch: ${name}`);
  const archive = `/tmp/${name}-acp.tar.gz`;
  await writeFile(archive, bytes);
  const files = execFileSync("tar", ["-tzf", archive], { encoding: "utf8" }).trim().split("\n");
  const expected = name === "claude" ? "claude-agent-acp" : "package/dist/index.js";
  const members = files.filter((file) => file.replace(/^\.\//u, "") === expected);
  if (members.length !== 1) throw new Error(`ACP archive must contain exactly one ${expected}`);
  // Extract only the exact reviewed executable to stdout; archive paths never become output paths.
  const program = execFileSync("tar", ["-xOzf", archive, members[0]!], { maxBuffer: 128 * 1024 * 1024 });
  const destination = `/opt/catch-acp/${name === "claude" ? "claude-agent-acp" : "codex.mjs"}`;
  await writeFile(destination, program);
  await chmod(destination, 0o555);
}
