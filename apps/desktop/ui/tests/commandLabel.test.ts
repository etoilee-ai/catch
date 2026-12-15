import { expect, it } from "vitest";
import type { ChatEntry } from "../src/api";
import { messages } from "../src/features/projects/conversation/messages";
import { toolLabel } from "../src/features/projects/conversation/toolPresentation";

const run = (command: string): ChatEntry => ({
  id: "run",
  kind: "tool",
  title: "",
  text: "",
  status: "completed",
  detail_bytes: 0,
  unavailable_bytes: 0,
  paths: [],
  at: null,
  tool: { kind: "execute", command },
});

it("names a command by the start of its first non-blank line", () => {
  expect(toolLabel(run("\n  \n  npm test  \nnpm run lint"), messages.zh)).toBe("运行命令 · npm test");
  expect(toolLabel(run("  \n"), messages.zh)).toBe("运行命令");
  expect(toolLabel(run(`echo ${"🌿".repeat(100)}`), messages.zh)).toBe(`运行命令 · echo ${"🌿".repeat(75)}…`);
  expect(toolLabel(run(`cat <<'EOF'${" ".repeat(5_000_000)}x`), messages.zh)).toBe("运行命令 · cat <<'EOF'…");
  expect(toolLabel(run(`${" ".repeat(1000)}npm test`), messages.zh)).toBe("运行命令 · npm test");
});
