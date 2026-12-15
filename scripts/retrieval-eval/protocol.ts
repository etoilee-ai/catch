import assert from "node:assert/strict";
import { parseArgs } from "node:util";
import type { Group } from "./agent-score.ts";

export type Agent = "claude" | "codex";
const groups: Group[] = ["A", "B", "C1", "C2", "D"];

function unique(input: string) {
  const list = input.split(",");
  assert(list.every(Boolean) && new Set(list).size === list.length, "Expected distinct nonempty names");
  return list;
}

function positive(input: string) {
  const n = Number(input);
  assert(Number.isSafeInteger(n) && n > 0, "Expected a positive integer");
  return n;
}

export function planOptions(args: string[]) {
  const { values: v, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      tasks: { type: "string" },
      groups: { type: "string", default: groups.join(",") },
      agent: { type: "string", default: "both" },
      repeat: { type: "string", default: "3" },
      scale: { type: "string" },
      jobs: { type: "string", default: "1" },
      seconds: { type: "string", default: "300" },
      budget: { type: "string" },
      model: { type: "string" },
      resume: { type: "string" },
      preflight: { type: "boolean" },
      "run-paid": { type: "boolean" },
    },
  });
  const name = positionals[0];
  assert(
    positionals.length === 1 && ["pilot", "swe-chat", "swe-chat-holdout", "quality60"].includes(name),
    "Choose pilot, swe-chat, swe-chat-holdout or quality60",
  );
  const paid = v["run-paid"] === true;
  assert(!paid || !v.preflight, "Choose either --preflight or --run-paid");
  if (v.resume !== undefined)
    assert(
      paid && /^run-[a-zA-Z0-9]{6}$/.test(v.resume),
      "--resume requires --run-paid and a run directory name",
    );
  const agents: Agent[] =
    v.agent === "both" ? ["claude", "codex"] : v.agent === "claude" || v.agent === "codex" ? [v.agent] : [];
  assert(
    agents.length && (agents.length === 1 || !(paid || v.model || v.budget)),
    "Select one --agent for paid trials, --model or --budget",
  );
  const budget = Number(v.budget ?? 1);
  assert(
    Number.isFinite(budget) && budget > 0 && (!v.budget || v.agent === "claude"),
    "--budget is a positive Claude USD limit only",
  );
  const selected = unique(v.groups).map((g): Group => {
    const group = groups.find((x) => x === g);
    assert(group, "Choose A,B,C1,C2,D");
    return group;
  });
  const scale = v.scale === undefined ? undefined : positive(v.scale);
  if (scale) assert([150, 1000, 10000].includes(scale), "Select --scale 150, 1000 or 10000");
  return {
    scale,
    name,
    resume: v.resume,
    paid,
    agents,
    groups: selected,
    model: v.model,
    budget,
    tasks: v.tasks === undefined ? undefined : unique(v.tasks),
    repeat: positive(v.repeat),
    jobs: positive(v.jobs),
    seconds: positive(v.seconds),
  };
}
