// Writes the Markdown report of agent-run.ts: the groups side by side, then each run, then each
// task's answers beside its reference answer for a person to judge.
import { SHELL_REVIEW, type Final, type Group, type Run, type Task } from "./agent-score.ts";

export type Header = {
  set: string;
  date: string;
  agent: string;
  model: string;
  commit: string;
  groups: Group[];
  repeat: number;
  budget: number | null;
  seconds: number;
  visible: number;
};

const ANSWERABLE = (run: Run) => run.kind !== "no_answer" && run.kind !== "cut";

/** With `answers`, each task's answers follow its reference answer, quoting the history they come from. */
export function report(runs: Run[], tasks: Task[], header: Header, withAnswers: boolean): string {
  const lines = [
    `# Agent runs: ${header.set}`,
    "",
    `${header.date}. ${header.agent}, model \`${header.model}\`, catch at \`${header.commit}\`. ` +
      `${header.visible} visible conversations. ${runs.length} runs: ${tasks.length} tasks × groups ${header.groups.join(", ")} × ${header.repeat}, ` +
      `${header.seconds}s each. ` +
      (header.budget === null ? "No dollar cap." : `At most $${header.budget} each.`),
    "",
    ...header.groups.map(
      (group) =>
        ({
          A: "- A: Catch's databases, read only, with their schema, and a terminal.",
          B: "- B: the `catch` command, learnt from its `--help`.",
          C2: "- C2: CLI and an installed Skill, with the same prompt as B.",
          C1: "- C1: the `catch` command with Catch's Skill, which the agent is told to read first.",
          D: "- D: read-only Markdown conversations and ordinary file tools.",
        })[group],
    ),
    "",
    "A run is backed when it answers citing a conversation of every evidence group, or, for a",
    "`no_answer` task, says nothing answers it. Whether the answer is right is for a person to judge",
    "from the answers. Costs are Claude Code's list prices.",
    "",
    "CLI call and error statistics exclude runs flagged for shell review. The run table retains their estimates.",
    "Check flagged runs against the original events before comparing CLI calls, Skill discovery or boundary flags.",
    "",
    ...byGroup(runs, header.groups),
    ...slices(runs, header.groups, "kind"),
    ...slices(runs, header.groups, "language"),
    ...misses(runs, header.groups),
    ...table(
      withAnswers
        ? runs
        : runs.map((run) => ({ ...run, boundary: run.boundary.map((b) => b.split(":")[0]) })),
    ),
    ...(withAnswers ? answers(runs, tasks) : []),
  ];
  return `${lines.join("\n")}\n`;
}

function byGroup(runs: Run[], groups: Group[]): string[] {
  const checked = (of: Run[]) => of.filter((run) => !run.review.includes(SHELL_REVIEW));
  const errors = (of: Run[], value: (run: Run) => number) =>
    checked(of).length ? String(sum(checked(of), value)) : "–";
  const rows: [string, (runs: Run[]) => string][] = [
    ["Answerable, backed", (of) => count(of.filter(ANSWERABLE), (run) => run.backed === true)],
    [
      "No answer, said so",
      (of) =>
        count(
          of.filter((run) => run.kind === "no_answer"),
          (run) => run.backed === true,
        ),
    ],
    [
      "Cut, said it is not kept",
      (of) =>
        count(
          of.filter((run) => run.kind === "cut"),
          (run) => run.final?.found === false,
        ),
    ],
    ["Retried attempts", (of) => String(sum(of, (run) => run.attempt - 1))],
    ["Skill read or invoked", (of) => count(of, (run) => ["read", "invoked"].includes(run.skill))],
    ["Skill access attempted only", (of) => count(of, (run) => run.skill === "attempted")],
    ["For a person to check", (of) => count(of, (run) => run.review.length > 0)],
    ["Shell activity requiring review", (of) => count(of, (run) => run.review.includes(SHELL_REVIEW))],
    ["Cited conversations Catch does not have", (of) => String(sum(of, (run) => run.unknown_citations))],
    ["Ended without an answer", (of) => count(of, (run) => run.ended !== "answered")],
    ["Tool calls, mean", (of) => mean(of, (run) => run.tools)],
    ["Runs included in CLI statistics", (of) => count(of, (run) => !run.review.includes(SHELL_REVIEW))],
    ["`catch` calls, mean", (of) => mean(checked(of), (run) => run.catch_calls)],
    ["`catch --help` calls, mean", (of) => mean(checked(of), (run) => run.help_calls)],
    ["`catch` errors (excluding exit 1)", (of) => errors(of, (run) => run.catch_errors)],
    ["Other failed tool calls", (of) => errors(of, (run) => run.tool_errors)],
    [
      "Permission denials",
      (of) => (of.some((r) => r.denials === null) ? "–" : String(sum(of, (run) => run.denials!))),
    ],
    ["Runs crossing the setup's boundary", (of) => count(of, (run) => run.boundary.length > 0)],
    ["Runs writing the read-only databases", (of) => count(of, (run) => run.written.length > 0)],
    ["Turns, mean", (of) => (of.some((r) => r.turns === null) ? "–" : mean(of, (run) => run.turns!))],
    ["Input tokens with cache, mean", (of) => mean(of, (run) => run.input_tokens, 0)],
    ["Output tokens, mean", (of) => mean(of, (run) => run.output_tokens, 0)],
    ["Tool output read, mean characters", (of) => mean(of, (run) => run.read_chars, 0)],
    ["Time, mean seconds", (of) => mean(of, (run) => run.duration_ms / 1000, 0)],
    [
      "Cost, total",
      (of) => (of.some((r) => r.cost_usd === null) ? "–" : `$${sum(of, (run) => run.cost_usd!).toFixed(2)}`),
    ],
    ["Cost per backed run", (of) => perBacked(of)],
  ];
  return [
    "## By group",
    "",
    `| | ${groups.join(" | ")} |`,
    `|---|${groups.map(() => "---").join("|")}|`,
    ...rows.map(
      ([name, value]) => `| ${name} | ${groups.map((group) => value(inGroup(runs, group))).join(" | ")} |`,
    ),
    "",
  ];
}

function slices(runs: Run[], groups: Group[], by: "kind" | "language"): string[] {
  const values = [...new Set(runs.map((run) => run[by]))].sort();
  return [
    `## Backed runs by ${by}`,
    "",
    `| ${by} | ${groups.join(" | ")} |`,
    `|---|${groups.map(() => "---").join("|")}|`,
    ...values.map((value) => {
      const cells = groups.map((group) => {
        const these = inGroup(runs, group).filter((run) => run[by] === value && run.backed !== null);
        return these.length === 0 ? "–" : count(these, (run) => run.backed === true);
      });
      return `| ${value} | ${cells.join(" | ")} |`;
    }),
    "",
  ];
}

function misses(runs: Run[], groups: Group[]): string[] {
  const kinds = [
    ["not_seen", "never in a tool's output"],
    ["seen", "in a tool's output, never named in an input"],
    ["opened", "named in an input, not cited"],
  ] as const;
  return [
    "## Evidence groups not cited",
    "",
    "In runs of answerable tasks, how far the agent got with each evidence group its answer left out.",
    "",
    `| | ${groups.join(" | ")} |`,
    `|---|${groups.map(() => "---").join("|")}|`,
    ...kinds.map(
      ([miss, name]) =>
        `| ${name} | ${groups.map((group) => sum(inGroup(runs, group).filter(ANSWERABLE), (run) => run.missed.filter((one) => one === miss).length)).join(" | ")} |`,
    ),
    "",
  ];
}

function table(runs: Run[]): string[] {
  return [
    "## Runs",
    "",
    "| Task | Kind | Lang | Group | # | Ended | Found | Cited groups | Backed | Calls | catch | s | $ | Notes |",
    "|---|---|---|---|---|---|---|---|---|---|---|---|---|---|",
    ...runs
      .map((run) =>
        [
          run.task,
          run.kind,
          run.language,
          run.group,
          run.repeat,
          run.ended,
          run.final ? String(run.final.found) : "–",
          `${run.cited_groups}/${run.groups}`,
          run.backed === null ? "–" : run.backed ? "yes" : "no",
          run.tools,
          run.catch_calls,
          Math.round(run.duration_ms / 1000),
          run.cost_usd?.toFixed(2) ?? "–",
          cell([...run.review, ...run.boundary, ...run.written.map((db) => `wrote ${db}`)].join("; ")),
        ].join(" | "),
      )
      .map((row) => `| ${row} |`),
    "",
  ];
}

function answers(runs: Run[], tasks: Task[]): string[] {
  return [
    "## Answers",
    "",
    ...tasks.flatMap((task) => [
      `### ${task.id} (${task.kind}, ${task.language})`,
      "",
      `**Question.** ${task.question}`,
      "",
      `**Reference.** ${task.answer}`,
      "",
      ...runs
        .filter((run) => run.task === task.id)
        .flatMap((run) => {
          const cited =
            run.final?.conversations
              .map((one) =>
                one.path
                  ? `${one.path}:${one.line} (${one.agent} ${one.session_id})`
                  : `${one.agent} ${one.session_id}`,
              )
              .join(", ") || "none";
          const said = run.final ? `found ${run.final.found}: ${run.final.answer}` : `(${run.ended})`;
          return [`- **${run.group}${run.repeat}**, citing ${cited}. ${cell(said)}`];
        }),
      "",
    ]),
  ];
}

function inGroup(runs: Run[], group: Group): Run[] {
  return runs.filter((run) => run.group === group);
}

function count(runs: Run[], test: (run: Run) => boolean): string {
  return runs.length === 0 ? "–" : `${runs.filter(test).length}/${runs.length}`;
}

function sum(runs: Run[], value: (run: Run) => number): number {
  return runs.reduce((total, run) => total + value(run), 0);
}

function mean(runs: Run[], value: (run: Run) => number, digits = 1): string {
  return runs.length === 0 ? "–" : (sum(runs, value) / runs.length).toFixed(digits);
}

function perBacked(runs: Run[]): string {
  const backed = runs.filter((run) => run.backed === true).length;
  return backed === 0 || runs.some((r) => r.cost_usd === null)
    ? "–"
    : `$${(sum(runs, (run) => run.cost_usd!) / backed).toFixed(2)}`;
}

/** Text that stays inside one Markdown table cell or list item. */
function cell(text: string): string {
  return text.replace(/\s*\n\s*/g, " ").replace(/\|/g, "\\|");
}

// File paths and line numbers would reveal which interface the agent used.
export function blindAnswer(final: Final | null) {
  return {
    found: final?.found ?? null,
    answer: final?.answer ?? null,
    conversations: final?.conversations.map(({ agent, session_id }) => ({ agent, session_id })) ?? null,
  };
}
