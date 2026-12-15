import type { Group, Task } from "./agent-score.ts";
const SETUPS: Record<Group, string> = {
  D: "Read the Markdown conversations in ./library using ordinary file tools. Each file identifies its agent and session.",
  A: "Catch's databases are in ./catch-data, read only, and ./CATCH_DATA.md describes them: read it first.",
  B: "The `catch` command reads what Catch keeps: run `catch --help` to see how to use it.",
  C2: "The `catch` command reads what Catch keeps: run `catch --help` to see how to use it.",
  C1: "The `catch` command reads what Catch keeps: read ./skills/catch/SKILL.md first and follow it.",
};
// The prompt names the answer's language rather than leaving a run to infer it from the question.
// A `mixed` question is Chinese with English terms (fixtures/retrieval-eval/README.md).
const ANSWER_LANGUAGES: Record<string, string> = {
  en: "English",
  zh: "Simplified Chinese",
  mixed: "Simplified Chinese",
};

export function prompt(group: Group, task: Task, assignedOnly = false, desktop = false): string {
  const setup = desktop ? "Read the conversations in ./library with ordinary file tools." : SETUPS[group];
  return [
    "Catch keeps the user's earlier conversations with their coding agents on this machine. Answer the",
    `user's question below from that history. ${setup}${assignedOnly ? " Use only the assigned interface to access conversation history." : ""}`,
    "",
    `Question: ${task.question}`,
    "",
    `Answer in ${answerLanguage(task)}. End your reply with one JSON block:`,
    "",
    "```json",
    desktop
      ? '{"found": true, "answer": "…", "conversations": [{"path": "folder/file.md", "line": 1}]}'
      : '{"found": true, "answer": "…", "conversations": [{"agent": "…", "session_id": "…"}]}',
    "```",
    "",
    "- `found`: false when the history does not answer the question.",
    desktop
      ? "- Cite each supporting passage by its exact path relative to library and a one-based line number."
      : "- `conversations`: the conversations your answer rests on, with the agent and session id Catch gives each.",
  ].join("\n");
}

export function answerLanguage(task: Task): string {
  const language = ANSWER_LANGUAGES[task.language];
  if (!language) throw new Error(`${task.id}: its language ${task.language} is none of en, zh or mixed`);
  return language;
}
