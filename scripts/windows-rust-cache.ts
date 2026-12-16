import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  createWriteStream,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";

const workflow = ".github/workflows/windows-rust-cache.yml";
const archive = "windows-rust-deps.tar.zst";
const seedEvents = ["push", "schedule", "workflow_dispatch"];
const minimumLifetime = 8 * 24 * 60 * 60 * 1000;

interface Artifact {
  id: number;
  name: string;
  expired: boolean;
  expires_at: string;
  digest?: string;
  workflow_run?: {
    id: number;
    head_branch: string;
    head_sha: string;
    repository_id: number;
    head_repository_id: number;
  };
}

type Request = (path: string, signal: AbortSignal) => Promise<Response>;

async function json<T>(request: Request, path: string, signal: AbortSignal): Promise<T> {
  const response = await request(path, signal);
  if (!response.ok) throw new Error(`GitHub API returned HTTP ${response.status}`);
  return (await response.json()) as T;
}

export async function findCache(request: Request, name: string, repositoryId: number, usableUntil: number) {
  const signal = AbortSignal.timeout(8_000);
  const { artifacts } = await json<{ artifacts: Artifact[] }>(
    request,
    `/actions/artifacts?name=${encodeURIComponent(name)}&per_page=20`,
    signal,
  );
  for (const artifact of artifacts) {
    const source = artifact.workflow_run;
    if (
      artifact.name !== name ||
      artifact.expired ||
      !(Date.parse(artifact.expires_at) > usableUntil) ||
      !Number.isSafeInteger(artifact.id) ||
      !/^sha256:[a-f0-9]{64}$/u.test(artifact.digest ?? "") ||
      source?.head_branch !== "main" ||
      source.repository_id !== repositoryId ||
      source.head_repository_id !== repositoryId
    )
      continue;
    const run = await json<{
      path: string;
      event: string;
      status: string;
      conclusion: string;
      head_sha: string;
    }>(request, `/actions/runs/${source.id}`, signal);
    if (
      run.path === workflow &&
      run.status === "completed" &&
      run.conclusion === "success" &&
      run.head_sha === source.head_sha &&
      seedEvents.includes(run.event)
    )
      return artifact;
  }
}

export async function downloadCache(request: Request, artifact: Artifact, zip: string) {
  // The archive exceeds 650 MiB and shares the connection with Cargo during restore.
  const signal = AbortSignal.timeout(90_000);
  const response = await request(`/actions/artifacts/${artifact.id}/zip`, signal);
  if (!response.ok || !response.body) throw new Error(`Artifact download returned HTTP ${response.status}`);
  const digest = createHash("sha256");
  const hash = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      digest.update(chunk);
      callback(null, chunk);
    },
  });
  const body = Readable.fromWeb(response.body as NodeReadableStream<Uint8Array>);
  await pipeline(body, hash, createWriteStream(zip), { signal });
  if (`sha256:${digest.digest("hex")}` !== artifact.digest) throw new Error("Artifact ZIP checksum mismatch");
}

function restoreTarget(zip: string, scratch: string, gitTar: string) {
  const windowsTar = join(required("SystemRoot"), "System32", "tar.exe");
  const target = join(scratch, "target");
  execFileSync(windowsTar, ["-xf", zip, "-C", scratch, archive], { stdio: "inherit", timeout: 60_000 });
  execFileSync(
    gitTar,
    ["--force-local", "--use-compress-program", "zstd -d", "-xf", join(scratch, archive), "-C", scratch],
    { stdio: "inherit", timeout: 60_000 },
  );
  assert.ok(
    statSync(join(target, "debug", ".fingerprint")).isDirectory(),
    "Dependency fingerprints are missing",
  );
  renameSync(target, "target");
}

function packageDependencies(gitTar: string) {
  const { packages } = JSON.parse(
    execFileSync("cargo", ["metadata", "--locked", "--no-deps", "--format-version", "1"], {
      encoding: "utf8",
    }),
  ) as { packages: { name: string }[] };
  execFileSync("cargo", ["clean", "--locked", ...packages.flatMap(({ name }) => ["-p", name])], {
    stdio: "inherit",
  });
  execFileSync(
    gitTar,
    [
      "--force-local",
      "--use-compress-program",
      "zstd -T0",
      "-cf",
      join(required("RUNNER_TEMP"), archive),
      "target/debug/.fingerprint",
      "target/debug/build",
      "target/debug/deps",
    ],
    { stdio: "inherit", timeout: 60_000 },
  );
}

function required(name: string) {
  const value = process.env[name];
  assert.ok(value, `Missing ${name}`);
  return value;
}

function cacheName() {
  const tools = required("ProgramFiles(x86)");
  const vswhere = join(tools, "Microsoft Visual Studio", "Installer", "vswhere.exe");
  const visualStudio = execFileSync(
    vswhere,
    [
      "-latest",
      "-products",
      "*",
      "-requires",
      "Microsoft.VisualStudio.Component.VC.Tools.x86.x64",
      "-property",
      "installationPath",
    ],
    { encoding: "utf8", timeout: 10_000 },
  ).trim();
  assert.ok(visualStudio, "MSVC installation not found");
  const msvc = readFileSync(
    join(visualStudio, "VC", "Auxiliary", "Build", "Microsoft.VCToolsVersion.default.txt"),
    "utf8",
  ).trim();
  const sdk = readdirSync(join(tools, "Windows Kits", "10", "Include"))
    .filter((version) => /^\d+\./u.test(version))
    .sort();
  assert.ok(msvc && sdk.length, "MSVC or Windows SDK version not found");
  const rust = execFileSync("rustc", ["-vV"], { encoding: "utf8", timeout: 30_000 }).trim();
  const flags = Object.entries(process.env)
    .filter(([name]) =>
      /^(CARGO_(BUILD_TARGET|ENCODED_RUSTFLAGS|INCREMENTAL|PROFILE_.+)|RUSTFLAGS|RUSTC(_WORKSPACE)?_WRAPPER|WINDOWSSDKVERSION|VCTOOLSVERSION|CC|CXX|CFLAGS|CXXFLAGS)$/iu.test(
        name,
      ),
    )
    .sort(([left], [right]) => left.localeCompare(right));
  const key = createHash("sha256")
    .update(JSON.stringify([required("CACHE_INPUTS"), required("RUNNER_ARCH"), rust, msvc, sdk, flags]))
    .digest("hex");
  return `windows-rust-deps-v1-${key}`;
}

async function main(mode: string | undefined) {
  if (mode === "archive") {
    packageDependencies(join(required("ProgramFiles"), "Git", "usr", "bin", "tar.exe"));
    return;
  }
  assert.ok(mode === "seed" || mode === "restore", "Expected seed, restore or archive");
  let scratch: string | undefined;
  try {
    const name = cacheName();
    const base = `${required("GITHUB_API_URL")}/repos/${required("GITHUB_REPOSITORY")}`;
    const request: Request = (path, signal) =>
      fetch(`${base}${path}`, {
        headers: { authorization: `Bearer ${required("GH_TOKEN")}`, accept: "application/vnd.github+json" },
        signal,
      });
    const source = await findCache(
      request,
      name,
      Number(required("GITHUB_REPOSITORY_ID")),
      Date.now() + (mode === "seed" ? minimumLifetime : 0),
    );
    if (mode === "seed") {
      if (source === undefined) appendFileSync(required("GITHUB_OUTPUT"), `seed-name=${name}\n`);
      process.stdout.write(
        source ? `Dependency archive already published (${source.id})\n` : `Seeding ${name}\n`,
      );
    } else if (source && !existsSync("target")) {
      // Use a sibling of target so a failed extraction never contaminates a cold build.
      scratch = mkdtempSync(".windows-rust-deps-");
      const zip = join(scratch, "artifact.zip");
      await downloadCache(request, source, zip);
      const gitTar = join(required("ProgramFiles"), "Git", "usr", "bin", "tar.exe");
      restoreTarget(zip, scratch, gitTar);
      process.stdout.write(`Restored Windows Rust dependencies from main artifact ${source.id}\n`);
    } else {
      process.stdout.write(`Windows Rust dependency archive unavailable (${name}); building cold\n`);
    }
  } catch (error) {
    if (mode === "seed") throw error;
    console.warn(
      `Windows Rust dependency archive skipped: ${error instanceof Error ? error.message : "unknown error"}`,
    );
  } finally {
    if (scratch) {
      try {
        rmSync(scratch, { recursive: true, force: true });
      } catch {
        console.warn("Could not remove the temporary Rust dependency archive");
      }
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main(process.argv[2]);
