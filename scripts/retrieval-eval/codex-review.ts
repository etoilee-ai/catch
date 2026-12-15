import assert from "node:assert/strict";
import { readFileSync as read } from "node:fs";
import { score, boundaries, type Event } from "./agent-score.ts";
import { root } from "./snapshot.ts";
import type { Question } from "./quality60.ts";
import { decode } from "./markdown.ts";

// Preserve punctuation and line boundaries. A search hit may include a
// filename and line number, or the CLI may have serialized message text.
function outputLines(raw: string) {
  const lines = new Set<string>();
  for (const line of raw.split(/\r?\n/)) {
    lines.add(line.trim());
    lines.add(line.replace(/^(?:[^\n]+?\.md[:-])?\s*\d+[:-]/, "").trim());
  }
  if (/^\s*[[{]/.test(raw)) {
    try {
      JSON.parse(raw, (key, value: unknown) => {
        if (key === "text" && typeof value === "string")
          for (const line of value.split(/\r?\n/)) lines.add(line.trim());
        return value;
      });
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      // Plain text and truncated output can also start with a bracket.
    }
  }
  return lines;
}

type Item = {
  type: string;
  id: string;
  command: string;
  exit_code: number | null;
  aggregated_output: string;
  text: string;
};
type NativeEvent = {
  type: string;
  item: Item;
  usage: { input_tokens: number; output_tokens: number; cached_input_tokens: number };
};

export function review(
  file: string,
  task: Question,
  group: "B" | "D",
  ms: number,
  library: Map<string, string>,
) {
  const sessions = new Set(library.keys());
  const { trace, usage, items, answer } = codexEvents(file, ms);
  const run = score(trace, {
    task,
    group,
    repeat: 1,
    sessions,
    boundaries: boundaries(group, root),
    written: [],
    stopped: null,
  });
  const invalid = run.final?.conversations.filter((c) => !library.has(c.agent + "/" + c.session_id));
  const outputs = items
    .filter((i) => i.type === "command_execution")
    .map((i) => ({
      id: i.id,
      lines: outputLines(i.aggregated_output ?? ""),
    }));
  const witnesses = task.evidence.map((sources) => {
    const { agent, session, message, quote } = sources[0];
    const path = library.get(agent + "/" + session);
    assert(path, "Missing annotated conversation");
    const text = decode(read(path, "utf8")).messages[message - 1]?.text;
    const line = text?.split(/\r?\n/).find((s) => s.toLowerCase().includes(quote.toLowerCase()));
    assert(line, task.id + " missing source quote");
    return outputs.find((o) => o.lines.has(line.trim()))?.id ?? null;
  });
  return { run, invalid, usage, answer, witnesses };
}

export function codexEvents(file: string, ms: number) {
  const events = read(file, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as NativeEvent);
  const usage = events
    .slice()
    .reverse()
    .find((e) => e.type === "turn.completed")?.usage;
  const items = events.filter((e) => e.type === "item.completed").map((e) => e.item);
  const answer = items
    .slice()
    .reverse()
    .find((i) => i.type === "agent_message")?.text;
  assert(usage && answer, "Incomplete Codex trial");
  const trace: Event[] = [];
  const completed = new Set(items.filter((i) => i.type === "command_execution").map((i) => i.id));
  for (const { type, item } of events) {
    if (type !== "item.started" && type !== "item.completed") continue;
    if (item.type !== "command_execution") continue;
    // Prefer the completed command, but retain unmatched starts as requests without results.
    if (type === "item.started" && completed.has(item.id)) continue;
    trace.push({
      type: "assistant",
      message: {
        content: [{ type: "tool_use", id: item.id, name: "Bash", input: { command: item.command } }],
      },
    });
    if (type === "item.started") continue;
    trace.push({
      type: "user",
      message: {
        content: [
          {
            type: "tool_result",
            tool_use_id: item.id,
            is_error: item.exit_code !== 0,
            exit_code: item.exit_code ?? null,
            content: item.aggregated_output,
          },
        ],
      },
    });
  }
  // Codex includes cached input in input_tokens. The shared scorer adds separate cache counters.
  trace.push({
    type: "result",
    result: answer,
    num_turns: events.filter((event) => event.type === "turn.completed").length,
    usage: { input_tokens: usage.input_tokens, output_tokens: usage.output_tokens },
    duration_ms: ms,
  });
  return { trace, usage, items, answer };
}
