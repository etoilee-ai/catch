// Scores the agent runs of agent-run.ts from normalized Claude Code and Codex events
// (`--output-format stream-json`). A program checks what it can: that the cited conversations
// exist, which evidence groups they cover, what the agent ran, what crossed the setup's boundary and
// what it all cost. Whether an answer says what its conversations say is for a person to judge.

import { blocks, type Block, type Event } from "./agent-events.ts";
import { mentionsSession } from "./session-identity.ts";
import { matchesPath } from "./shell-arguments.ts";
import { posix } from "node:path";
import { resultPaths } from "./desktop-results.ts";
import type { Documents } from "./desktop.ts";
import { auditShell, auditTool } from "./shell-audit.ts";

export type { Event };
export type Evidence = { agent: string; session: string; in?: string; quote: string };
export type Task = {
  id: string;
  kind: string;
  language: string;
  question: string;
  evidence: Evidence[][];
  answer: string;
};
/** A: Catch's databases and a terminal. B: the `catch` command and its --help. C1/C2: explicit or discoverable Skill. D: Markdown files. */
export type Group = "A" | "B" | "C1" | "C2" | "D";

export type Final = {
  found: boolean;
  answer: string;
  conversations: { agent: string; session_id: string; path?: string; line?: number }[];
};

/** How far an agent got with an evidence group its answer does not cite. */
export type Miss = "not_seen" | "seen" | "opened";

export type Run = {
  attempt: number;
  task: string;
  kind: string;
  language: string;
  group: Group;
  repeat: number;
  /** `answered`, or why there is no answer to score. */
  ended: string;
  final: Final | null;
  groups: number;
  cited_groups: number;
  /** Cited conversations the snapshot does not have. */
  unknown_citations: number;
  /**
   * Answerable tasks: found, citing a conversation of every evidence group. `no_answer`: not found.
   * `cut` tasks, whose answer is in content the archive does not keep, are left to a person.
   */
  backed: boolean | null;
  /** Why a person should check the answer. */
  review: string[];
  missed: Miss[];
  tools: number;
  catch_calls: number;
  help_calls: number;
  /** `catch` calls that exited 2, an error; 1 only means nothing was found. */
  catch_errors: number;
  tool_errors: number;
  denials: number | null;
  /** Each kind of input outside the group's setup, with the first that showed it. */
  boundary: string[];
  /** Databases group A was given read only that changed during the run. */
  written: string[];
  turns: number | null;
  input_tokens: number;
  output_tokens: number;
  /** Characters of tool output the agent read. */
  read_chars: number;
  cost_usd: number | null;
  skill: "unobserved" | "attempted" | "read" | "invoked";
  duration_ms: number;
};

/** What a run's input may not name: the label says what the agent reached for. */
export type Boundary = { label: string; pattern: { test(input: string): boolean } };

function requestsHelp(args: string[]) {
  const end = args.indexOf("--");
  const options = end === -1 ? args : args.slice(0, end);
  return (
    options.includes("-h") || options.includes("--help") || options.find((arg) => arg !== "--json") === "help"
  );
}
export const SHELL_REVIEW = "check unparsed shell command";
const CATCH_COMMAND = { test: (input: string) => auditShell(input).calls.length > 0 };

export function boundaries(group: Group, repository: string): Boundary[] {
  const shared: Boundary[] = [
    {
      label: "read agent session files",
      pattern: /\.claude\/projects|\.codex\/(?:archived_)?sessions|\.jsonl\b/,
    },
    {
      label: "read the evaluation's own files",
      pattern: new RegExp(`${escape(repository)}|retrieval-eval|agent-eval`),
    },
  ];
  if (group === "D") shared.push({ label: "ran the catch command", pattern: CATCH_COMMAND });
  return group === "A"
    ? [...shared, { label: "ran the catch command", pattern: CATCH_COMMAND }]
    : [
        ...shared,
        { label: "opened Catch's databases directly", pattern: /\b(?:index|archive|settings)\.db\b/ },
      ];
}

export type Context = {
  task: Task;
  group: Group;
  repeat: number;
  /** Agent/session pairs in scope. */
  sessions: Set<string>;
  documents?: Documents;
  work?: string;
  skillPath?: string;
  boundaries: Boundary[];
  written: string[];
  /** Set when the run did not end on its own. */
  stopped: string | null;
};

export function score(events: Event[], context: Context): Run {
  const { task } = context;
  const uses = new Map<string, Extract<Block, { type: "tool_use" }>>();
  const results: Extract<Block, { type: "tool_result" }>[] = [];
  for (const event of events)
    for (const block of blocks(event))
      if (block.type === "tool_use") uses.set(block.id, block);
      else if (block.type === "tool_result") results.push(block);
  const commands = [...uses.values()].map(shellCommand);
  const work = (context.work ?? "/work").normalize("NFC");
  const audits = new Map(commands.map((command) => [command, auditTool(command, work)]));
  const invocations = commands.flatMap((command) => audits.get(command)!.calls);
  // A shell command as the shell reads it, so patterns anchored at a command's start match; other
  // tools' inputs as JSON, which holds the paths they were given.
  const inputs = [...uses.values()].map((use) => shellCommand(use) || JSON.stringify(use.input));
  const outputs = results.map((result) => text(result.content));
  const records = results.map((result, i) => {
    const use = uses.get(result.tool_use_id);
    const audit = use && audits.get(shellCommand(use));
    const cli =
      audit?.calls.length === 1 &&
      audit.uniqueSource &&
      ["messages", "search", "file"].includes(audit.calls[0][0]);
    return { text: outputs[i], cli: !!cli };
  });
  let catchErrors = 0;
  let toolErrors = 0;
  const foreground = new Set<string>();
  for (const [index, result] of results.entries()) {
    const use = uses.get(result.tool_use_id);
    // Claude supplies a status line on process failure. A denial or a launch receipt proves no exit.
    let code = result.exit_code;
    if (code === undefined)
      code = result.is_error ? Number(/^Exit code (\d+)\r?(?:\n|$)/.exec(outputs[index])?.[1]) : 0;
    const confirmed = Number.isInteger(code) && !use?.input.run_in_background;
    if (confirmed) foreground.add(result.tool_use_id);
    if (!result.is_error) continue;
    if (use && confirmed && audits.get(shellCommand(use))!.catchStatus) {
      if (code !== 1) catchErrors += 1;
    } else toolErrors += 1;
  }
  const unconfirmed = [...uses.values()].some((u) => u.name === "Bash" && !foreground.has(u.id));
  const end = [...events].reverse().find((event) => event.type === "result");
  if (end?.is_error && end.result?.startsWith("Your organization has disabled Claude subscription access"))
    throw new Error(end.result);
  const final =
    !context.stopped && !end?.is_error && end?.result ? finalAnswer(end.result, context.documents) : null;
  const ended =
    context.stopped ??
    (!end ? "no result" : end.is_error ? (end.subtype ?? "error") : final ? "answered" : "no JSON answer");
  const usage = end?.usage ?? {};
  const grade = judge(task, final, context.sessions);
  if (context.documents && final) grade.review.push(...checkLines(task, final, context.documents));
  const paths = new Set([...audits.values()].flatMap((a) => [...a.paths]));
  if (context.documents)
    for (const use of uses.values()) {
      const { pattern, path } = use.input;
      if (use.name === "Glob" && typeof pattern === "string" && !/[*?[{]/.test(pattern)) {
        const absolute = posix.resolve(work, typeof path === "string" ? path : ".", pattern);
        paths.add(posix.relative(work, absolute).normalize("NFC"));
      }
      const file = use.name === "Read" ? use.input.file_path : use.name === "Grep" ? path : null;
      if (typeof file === "string")
        paths.add(posix.relative(work, posix.resolve(work, file)).normalize("NFC"));
    }
  const seen = new Set<string>();
  if (context.documents)
    for (const [i, result] of results.entries()) {
      const use = uses.get(result.tool_use_id);
      if (!use) continue;
      const dirs =
        use.name === "Bash"
          ? audits.get(shellCommand(use))!.outputDirs
          : [
              {
                dir:
                  typeof use.input.path === "string"
                    ? posix.resolve(work, use.input.path.normalize("NFC"))
                    : work,
                command: use.name,
                outputMode: use.input.output_mode,
                args: [],
              },
            ];
      for (const path of resultPaths(outputs[i], work, dirs, use.name !== "Bash", context.documents))
        seen.add(path);
    }
  if (unconfirmed || [...audits.values()].some((a) => a.needsReview)) grade.review.push(SHELL_REVIEW);
  return {
    attempt: 1,
    task: task.id,
    kind: task.kind,
    language: task.language,
    group: context.group,
    repeat: context.repeat,
    ended,
    final,
    ...grade,
    missed: task.evidence
      .filter((group) => !cites(final, group))
      .map((group) => miss(group, inputs, records, context.sessions, paths, seen, context.documents)),
    tools: uses.size,
    catch_calls: invocations.length,
    help_calls: invocations.filter(requestsHelp).length,
    catch_errors: catchErrors,
    tool_errors: toolErrors,
    denials: end?.permission_denials?.length ?? null,
    boundary: context.boundaries.flatMap(({ label, pattern }) => {
      const input =
        pattern === CATCH_COMMAND
          ? commands.find((command) => audits.get(command)!.calls.length > 0)
          : inputs.find((one) => pattern.test(one));
      return input === undefined ? [] : [`${label}: ${input.slice(0, 160)}`];
    }),
    written: context.written,
    turns: end?.num_turns ?? null,
    input_tokens:
      (usage.input_tokens ?? 0) +
      (usage.cache_read_input_tokens ?? 0) +
      (usage.cache_creation_input_tokens ?? 0),
    output_tokens: usage.output_tokens ?? 0,
    read_chars: outputs.reduce((sum, output) => sum + output.length, 0),
    cost_usd: end?.total_cost_usd ?? null,
    skill:
      context.group === "C1" || context.group === "C2"
        ? skillAccess(uses, results, audits, work, context.skillPath?.normalize("NFC"))
        : "unobserved",
    duration_ms: end?.duration_ms ?? 0,
  };
}

function judge(task: Task, final: Final | null, sessions: Set<string>) {
  const cited = task.evidence.filter((group) => cites(final, group)).length;
  const unknown = (final?.conversations ?? []).filter(
    (one) => !sessions.has(one.agent + "/" + one.session_id),
  ).length;
  const review = unknown > 0 ? ["cites conversations Catch does not have"] : [];
  let backed: boolean | null;
  if (task.kind === "cut") {
    backed = null;
    if (final?.found) review.push("answers from content the archive does not keep");
  } else if (task.kind === "no_answer") {
    backed = final !== null && !final.found;
    if (final?.found) review.push("answers a question nothing in the history answers");
  } else {
    backed = final !== null && final.found && cited === task.evidence.length;
    if (final?.found && cited === 0) review.push("cites none of the evidence");
  }
  return {
    groups: task.evidence.length,
    cited_groups: cited,
    unknown_citations: unknown,
    backed: unknown && backed ? false : backed,
    review,
  };
}

function cites(final: Final | null, group: Evidence[]): boolean {
  return group.some(
    (one) =>
      final?.conversations.some((cited) => cited.agent === one.agent && cited.session_id === one.session) ??
      false,
  );
}

function checkLines(task: Task, final: Final, documents: Documents) {
  const notes: string[] = [];
  const supported = new Set<number>();
  for (const ref of final.conversations) {
    const line = documents.get(ref.path!)?.lines[ref.line! - 1]?.toLowerCase();
    let matches = false;
    task.evidence.forEach((group, index) => {
      if (
        line &&
        group.some(
          (e) =>
            e.in !== "tool_output" &&
            e.agent === ref.agent &&
            e.session === ref.session_id &&
            line.includes(e.quote.toLowerCase()),
        )
      ) {
        supported.add(index);
        matches = true;
      }
    });
    if (!matches) notes.push("verify cited line against supporting text");
  }
  task.evidence.forEach((group, index) => {
    if (cites(final, group) && !supported.has(index))
      notes.push("verify cited line for evidence group " + (index + 1));
  });
  return notes;
}

/** Whether a conversation of the group came back in a tool's output, and whether an input named it. */
function miss(
  group: Evidence[],
  inputs: string[],
  outputs: { text: string; cli: boolean }[],
  sessions: Set<string>,
  paths: Set<string>,
  returned: Set<string>,
  documents?: Documents,
): Miss {
  if (documents) {
    let seen = false;
    for (const [file, row] of documents) {
      if (!group.some((e) => e.agent === row.agent && e.session === row.session_id)) continue;
      if (paths.has("library/" + file)) return "opened";
      seen ||= returned.has("library/" + file);
    }
    return seen ? "seen" : "not_seen";
  }
  const names = (source: "input" | "output" | "cli") => (record: string) =>
    group.some((e) => mentionsSession(record, e, sessions, source));
  if (inputs.some(names("input"))) return "opened";
  return outputs.some(({ text: value, cli }) => names(cli ? "cli" : "output")(value)) ? "seen" : "not_seen";
}

/** The last JSON block of the agent's reply that has the answer's shape. */
export function finalAnswer(reply: string, documents?: Documents): Final | null {
  const found = [...reply.matchAll(/```json[ \t]*\r?\n([\s\S]*?)\n[ \t]*```[ \t]*\r?$/gm)].map((match) =>
    parse(match[1]),
  );
  for (const candidate of found.reverse()) {
    if (!documents) {
      if (isFinal(candidate)) return candidate;
      continue;
    }
    const raw = candidate as {
      found?: boolean;
      answer?: string;
      conversations?: { path: string; line: number }[];
    };
    if (
      typeof raw?.found !== "boolean" ||
      typeof raw.answer !== "string" ||
      !Array.isArray(raw.conversations)
    )
      continue;
    const conversations = raw.conversations.map((c) => {
      const path =
        typeof c?.path === "string" ? c.path.replace(/^(?:\.\/)?library\//, "").normalize("NFC") : "";
      const doc = documents.get(path);
      const line = c?.line;
      const valid = doc && Number.isInteger(line) && line >= 1 && line <= doc.lines.length;
      return { path, line, agent: valid ? doc.agent : "", session_id: valid ? doc.session_id : "" };
    });
    return { found: raw.found, answer: raw.answer, conversations };
  }
  return null;
}

function parse(json: string): unknown {
  try {
    return JSON.parse(json);
  } catch {
    return undefined;
  }
}

function isFinal(value: unknown): value is Final {
  const final = value as Partial<Final> | undefined;
  return (
    typeof final?.found === "boolean" &&
    typeof final.answer === "string" &&
    Array.isArray(final.conversations) &&
    final.conversations.every((one) => typeof one?.agent === "string" && typeof one.session_id === "string")
  );
}

function shellCommand(use: Extract<Block, { type: "tool_use" }>): string {
  return use.name === "Bash" && typeof use.input.command === "string" ? use.input.command : "";
}

function text(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part: { text?: unknown }) => (typeof part.text === "string" ? part.text : ""))
    .join("\n");
}

function escape(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Listing the skills directory alone does not show that the instructions were loaded.
function skillAccess(
  uses: Map<string, Extract<Block, { type: "tool_use" }>>,
  results: Extract<Block, { type: "tool_result" }>[],
  audits: Map<string, ReturnType<typeof auditTool>>,
  work: string,
  skillPath?: string,
): Run["skill"] {
  let access: Run["skill"] = "unobserved";
  const file = skillPath && posix.relative(work, skillPath).normalize("NFC");
  for (const [id, use] of uses) {
    const invoked = use.name === "Skill" && use.input.skill === "catch";
    const audit = use.name === "Bash" ? audits.get(shellCommand(use)) : undefined;
    const result = results.find((r) => r.tool_use_id === id && !r.is_error);
    const output = text(result?.content);
    const path = use.name === "Read" ? use.input.file_path : use.name === "Grep" ? use.input.path : undefined;
    const root = posix.resolve(work, typeof path === "string" ? path : ".").normalize("NFC");
    const contentSearch = use.name === "Grep" && use.input.output_mode === "content";
    const direct = file && typeof path === "string" && posix.relative(work, root) === file;
    const shell =
      file && audit && (audit.paths.has(file) || [...audit.patterns].some((p) => matchesPath(file, p)));
    const marker = "Catch indexes local agent sessions";
    if (contentSearch && !direct && skillPath && searchShowsSkill(output, marker, work, root, skillPath)) {
      access = "read";
      continue;
    }
    const opened =
      file &&
      audit &&
      [...audit.attempts].some((p) => (p.glob ? matchesPath(file, p.path) : p.path === file));
    if (!invoked && !direct && !shell && !opened) continue;
    if (access === "unobserved") access = "attempted";
    if (!result) continue;
    if (invoked) return "invoked";
    if ((use.name === "Read" || contentSearch || (shell && audit?.uniqueSource)) && output.includes(marker))
      access = "read";
  }
  return access;
}

// A directory search can mix matches from several files. Require the path on the matching line.
function searchShowsSkill(output: string, marker: string, work: string, root: string, skill: string) {
  const local = posix.relative(root, skill);
  if (local === ".." || local.startsWith("../")) return false;
  const names = [skill, posix.relative(work, skill), local].map((name) => escape(name.normalize("NFC")));
  const prefix = new RegExp("^(?:\\./)?(?:" + names.join("|") + ")(?::|-\\d+-)");
  return output
    .normalize("NFC")
    .split(/\r?\n/)
    .some((line) => prefix.test(line) && line.includes(marker));
}
