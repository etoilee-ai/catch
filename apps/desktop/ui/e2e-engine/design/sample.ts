import type { Page } from "@playwright/test";

import type { Faults } from "../dev-server.ts";
import { openFromAllProjects } from "../support/chat.ts";

// Names recorded in fixtures/engine-preview/design/home.
export const previewSamples = {
  playgroundProject: "catch-playground",
  researchProject: "research",
  nginxPrompt: "这段 nginx 配置为什么一直 502？",
  idempotentNoteTitle: "save_note 幂等方案",
  streamingPlanTitle: "Codex 适配器流式读取方案",
  designTitle: "Catch v1 设计稿",
} as const;

/** The agent of the streaming conversation, whose CLI a missing-CLI scene removes. */
export const streamingAgent = "codex";

/** Codex sessions of the sample, by the id their records hold. */
export const codexSessions = {
  nginx: "01a1e47a-8488-72c8-8b8f-ac3e730dafff",
  timezone: "01a1e760-1848-7dd7-833c-99f477009a3d",
  streaming: "01a1e883-3b88-7e84-808c-4b1094a939fa",
} as const;

/** The agent files of those sessions, relative to the server's home. */
export const codexFiles = {
  nginx: `.codex/sessions/2026/11/16/rollout-2026-11-16T21-09-57-${codexSessions.nginx}.jsonl`,
  timezone: `.codex/sessions/2026/11/17/rollout-2026-11-17T10-39-57-${codexSessions.timezone}.jsonl`,
  streaming: `.codex/sessions/2026/11/17/rollout-2026-11-17T15-57-57-${codexSessions.streaming}.jsonl`,
} as const;

/** Two Codex records isolated, as files whose parser stopped are (`isolate` fault). */
export const isolatedCodex = { isolate: [codexSessions.nginx, codexSessions.timezone] };

/** Opens the streaming conversation, Codex's, from every project's list. */
export const openStreamingConversation = (page: Page) =>
  openFromAllProjects(page, /^把 Codex 适配器改成流式读取/);

/**
 * The streaming conversation's worktree moved: its parent refuses to be read, so the engine finds
 * no directory where the conversation was recorded.
 */
export const movedWorktree: Faults = { unreadable: ["Downloads/示例/client"] };
