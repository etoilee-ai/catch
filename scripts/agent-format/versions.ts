import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export function cliVersion(value: unknown, channel?: "next" | "alpha"): string {
  if (
    typeof value !== "string" ||
    value !== value.trim() ||
    (!(channel && (value === "latest" || value === channel)) &&
      !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u.test(value))
  )
    throw new Error("CLI versions must be exact stable pins or an allowed tag for the selected agent");
  return value;
}

export function cliVersions(mode: string, contract: unknown) {
  if (mode === "latest") return { claude: "latest", codex: "latest" };
  if (mode === "preview") return { claude: "next", codex: "alpha" };
  if (mode !== "reviewed") throw new Error("CLI mode must be reviewed, latest or preview");
  const pins = (contract as { pins?: { cli?: Record<string, unknown> } } | null)?.pins?.cli;
  return {
    claude: cliVersion(pins?.["claude-code"]),
    codex: cliVersion(pins?.codex),
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === "validate") {
    cliVersion(process.argv[3], "next");
    cliVersion(process.argv[4], "alpha");
  } else {
    const contract: unknown = JSON.parse(readFileSync(new URL("contract.json", import.meta.url), "utf8"));
    const versions = cliVersions(process.argv[2], contract);
    process.stdout.write(`claude=${versions.claude}\ncodex=${versions.codex}\n`);
  }
}
