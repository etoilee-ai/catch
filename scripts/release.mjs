import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { verifyReleaseTag } from "./release-promotion/release-tag.ts";
import { validateVersion } from "./release-promotion/release-plan.ts";
import { buildChannel } from "./build-channel.mjs";
import { updaterEndpoint } from "./release-promotion/feed-address.ts";
import { publish, withdraw } from "./release-promotion/github-release.ts";

const { env } = process;
const [command, destination] = process.argv.slice(2);
function required(name) {
  const value = env[name]?.trim();
  if (!value) throw new Error(`Missing ${name}`);
  return value;
}

function releaseInputs() {
  const version = required("CATCH_RELEASE_VERSION");
  validateVersion(version);
  const notes = required("CATCH_RELEASE_NOTES");
  const channel = required("CATCH_RELEASE_CHANNEL");
  if (channel !== "stable") throw new Error("Only stable packages have a release feed");
  const tag = `v${version}`;
  return { version, notes, tag };
}

function checkTag(tag, sha) {
  verifyReleaseTag(
    { repository: required("GITHUB_REPOSITORY"), sha: sha ?? required("GITHUB_SHA") },
    tag,
    (executable, args) =>
      execFileSync(executable, args, {
        encoding: "utf8",
        timeout: 20_000,
        stdio: ["ignore", "pipe", "inherit"],
      }),
  );
}

function writeBuildConfig(path) {
  const { version } = releaseInputs();
  writeFileSync(
    path,
    JSON.stringify({
      ...buildChannel("build", [], env).config,
      version,
      // The release jobs bundle the agent executables and the CLI, and on macOS sign them, before
      // the build. Preserve those bytes.
      build: { beforeBuildCommand: "pnpm --filter @catch/desktop-ui build" },
      bundle: { createUpdaterArtifacts: true },
      plugins: {
        updater: {
          pubkey: required("CATCH_UPDATER_PUBLIC_KEY"),
          endpoints: [updaterEndpoint(required("GITHUB_REPOSITORY"))],
          requireSignedVersion: true,
        },
      },
    }),
  );
}

if (command === "validate") releaseInputs();
else if (command === "check-tag") checkTag(releaseInputs().tag);
else if (command === "configure" && destination) writeBuildConfig(destination);
else if (command === "publish" && destination) await publish(destination, env);
else if (command === "withdraw") await withdraw(env);
else
  throw new Error(
    "Usage: node scripts/release.mjs validate | check-tag | configure <config> | publish <artifacts> | withdraw",
  );
