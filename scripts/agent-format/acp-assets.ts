import { readFileSync } from "node:fs";

const manifest = (name: string) =>
  JSON.parse(readFileSync(new URL(`../${name}-release.json`, import.meta.url), "utf8")) as {
    assets: { name: string; url: string; sha256: string }[];
  };
const claude = manifest("claude").assets.find((asset) => asset.name === "claude-agent-acp-linux-x64.tar.gz");
const codex = manifest("codex").assets[0];
if (!claude || !codex) throw new Error("reviewed Linux ACP assets are missing");
process.stdout.write(JSON.stringify({ claude, codex }));
