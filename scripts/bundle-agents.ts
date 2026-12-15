// Bundle pinned adapters and the JavaScript runtime. Agent CLIs and credentials belong to the user.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  createReadStream,
  chmodSync,
  copyFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { download } from "./download.ts";

type Asset = { name: string; sha256: string; url: string };
type Release = { version: string; assets: Asset[] };
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const output = join(root, "apps/desktop/src-tauri/resources/agents");
const suffix = process.platform === "win32" ? ".exe" : "";
const platform = process.platform === "win32" ? "windows" : process.platform;
const arch = process.arch;
if (!["darwin", "windows", "linux"].includes(platform) || !["arm64", "x64"].includes(arch))
  throw new Error("Unsupported adapter platform");
let tar = "tar";
if (platform === "windows") {
  const system = process.env.SystemRoot;
  if (!system) throw new Error("SystemRoot is required to locate Windows tar.exe");
  // Git Bash can put GNU tar first on PATH. Windows bsdtar handles ZIPs and drive-letter paths.
  tar = join(system, "System32", "tar.exe");
}
const nodePlatform = platform === "windows" ? "win" : platform;
const nodeExtension = platform === "windows" ? ".zip" : ".tar.gz";
mkdirSync(output, { recursive: true });
// A previous build may still have the retired native Codex adapter in the resources directory.
rmSync(join(output, "codex-acp" + suffix), { force: true });
const digest = async (path: string) => {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
};
for (const { source, name, filename, assetMatches } of [
  {
    source: "claude",
    name: "claude-agent-acp",
    filename: "claude-agent-acp" + suffix,
    assetMatches: (asset: Asset) =>
      asset.name === `claude-agent-acp-${platform}-${arch}.${platform === "linux" ? "tar.gz" : "zip"}`,
  },
  {
    source: "codex",
    name: "codex-acp",
    filename: "codex-acp.mjs",
    assetMatches: (asset: Asset) => asset.name.endsWith(".tgz"),
  },
  {
    source: "node",
    name: "codex-node",
    filename: "codex-node" + suffix,
    assetMatches: (asset: Asset) => asset.name.endsWith(`-${nodePlatform}-${arch}${nodeExtension}`),
  },
] as const) {
  const release = JSON.parse(readFileSync(join(root, `scripts/${source}-release.json`), "utf8")) as Release;
  const asset = release.assets.find(assetMatches);
  if (!asset) throw new Error(`No pinned asset for ${name} on ${platform}-${arch}`);
  const executable = join(output, filename);
  const license = join(output, `${name}-LICENSE`);
  const receipt = join(output, `${name}.json`);
  if (source === "claude") copyFileSync(join(root, "scripts/licenses/claude-agent-LICENSE"), license);
  if (existsSync(receipt) && existsSync(executable) && existsSync(license)) {
    const saved = JSON.parse(readFileSync(receipt, "utf8"));
    if (saved.archive === asset.sha256 && saved.binary === (await digest(executable))) continue;
  }
  console.error(`Downloading ${name} ${release.version}`);
  const temp = mkdtempSync(join(tmpdir(), "catch-adapter-"));
  try {
    const archive = join(temp, asset.name);
    await download(asset.url, archive);
    if ((await digest(archive)) !== asset.sha256) throw new Error(`Checksum mismatch for ${asset.name}`);
    const entries = execFileSync(tar, ["-tf", archive], { encoding: "utf8" }).split(/\r?\n/u).filter(Boolean);
    const nodeRoot = asset.name.slice(0, -nodeExtension.length);
    const input = entries.filter((entry) => {
      if (source === "codex") return entry === "package/dist/index.js";
      if (source === "node")
        return entry === `${nodeRoot}/${platform === "windows" ? "node.exe" : "bin/node"}`;
      return basename(entry) === filename;
    });
    if (input.length !== 1) throw new Error(`Expected one ${name} entry in ${asset.name}`);
    const extract = (entry: string, destination: string) => {
      const fd = openSync(destination, "w");
      try {
        execFileSync(tar, ["-xOf", archive, "--", entry], { stdio: ["ignore", fd, "inherit"] });
      } finally {
        closeSync(fd);
      }
    };
    extract(input[0]!, executable);
    if (source !== "codex") chmodSync(executable, 0o755);
    if (source === "claude") {
      const licenses = entries.filter(
        (entry) => /^(LICENSE|NOTICE|COPYING)/iu.test(basename(entry)) && !entry.endsWith("/"),
      );
      for (const [index, entry] of licenses.entries())
        extract(entry, join(output, `${name}-${index}-${basename(entry)}`));
    } else {
      extract(source === "codex" ? "package/LICENSE" : `${nodeRoot}/LICENSE`, license);
    }
    writeFileSync(
      receipt,
      JSON.stringify(
        {
          version: release.version,
          archive: asset.sha256,
          binary: await digest(executable),
          bytes: statSync(executable).size,
          source: asset.url,
        },
        null,
        2,
      ),
    );
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
