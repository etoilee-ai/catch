// The data most UI tests start from: small enough to read, varied enough to cover each page.
import type { Changes, Project, ProjectChange, SearchResults, Session, SyncState } from "../src/api/api";
import type { ChatSnapshot } from "../src/api/chat-api";
import type { FakeData } from "./support/fakeApi";
import type { FakeAttention } from "./support/fakeData";
import { NO_RESULTS } from "./support/fakeReads";

const MINUTE = 60_000;

/** What the shell announces after a sync that archived something. */
export const syncWrote: Changes = {
  sync: true,
  data: true,
  edits: false,
  chats: false,
  watch: false,
  bodies: false,
};

/** How a test that holds the app's `onDataChanged` listener calls it. */
export type Announce = (changes: Changes) => void;
const now = Date.now();

function mockSession(projectId: string, id: string, minutesAgo: number, fields: Partial<Session>): Session {
  return {
    agent: "claude-code",
    session_id: id,
    project_id: projectId,
    cwd: projectId,
    first_prompt: null,
    last_message: null,
    last_sender: null,
    turn_count: 1,
    files_changed: 0,
    started_at: now - (minutesAgo + 30) * MINUTE,
    updated_at: now - minutesAgo * MINUTE,
    archived: false,
    ...fields,
  };
}

export const testData: FakeData = {
  agents: [
    {
      id: "claude-code",
      name: "Claude Code",
      can_resume: true,
      session_folders: ["projects"],
      install_url: "https://code.claude.com/docs/en/quickstart",
      sign_in_url: "https://code.claude.com/docs/en/iam",
    },
    {
      id: "codex",
      name: "Codex",
      can_resume: true,
      session_folders: ["sessions", "archived_sessions"],
      install_url: "https://developers.openai.com/codex/cli",
      sign_in_url: "https://developers.openai.com/codex/auth",
    },
  ],
  projects: [
    {
      id: "/Users/dev/work/storefront",
      name: "storefront",
      color: null,
      purpose: null,
      session_count: 2,
      agents: ["claude-code", "codex"],
      last_activity: now - 5 * MINUTE,
    },
    {
      id: "/Users/dev/work/billing",
      name: "billing",
      color: null,
      purpose: null,
      session_count: 1,
      agents: ["claude-code"],
      last_activity: now - 3 * 60 * MINUTE,
    },
    {
      id: "",
      name: "",
      color: null,
      purpose: null,
      session_count: 1,
      agents: ["claude-code"],
      last_activity: now - 26 * 60 * MINUTE,
    },
  ],
  overviews: {
    "/Users/dev/work/storefront": {
      purpose: { text: "网店前端：商品页、购物车和结算。", source: "readme" },
    },
  },
  sessions: [
    mockSession("/Users/dev/work/storefront", "s1", 5, {
      first_prompt: "登录页在 Safari 上白屏，帮我查一下原因。再记录排查过程。",
      last_message: "改好了：Safari 不支持正则后行断言，换成了普通的分组。",
      last_sender: "agent",
      turn_count: 4,
    }),
    mockSession("/Users/dev/work/storefront", "s2", 50, {
      agent: "codex",
      first_prompt: "给购物车加上数量上限",
      last_message: "再把提示文案改短一点",
      last_sender: "user",
      turn_count: 3,
    }),
    mockSession("/Users/dev/work/billing", "s3", 180, {
      first_prompt: "把发票导出改成按月分组",
      last_message: "已按月分组，并补了测试。",
      last_sender: "agent",
      turn_count: 2,
    }),
    mockSession("", "s4", 26 * 60, { turn_count: 0 }),
  ],
  artifacts: [
    {
      path: "/Users/dev/work/storefront/docs/Safari 白屏排查.md",
      kind: "document",
      title: "Safari 白屏排查记录",
      agent: "claude-code",
      session_id: "s1",
      project_id: "/Users/dev/work/storefront",
      written_at: now - 6 * MINUTE,
      created: true,
      source: "agent_write",
      prompt: "登录页在 Safari 上白屏，帮我查一下原因。再记录排查过程。",
      missing: false,
      references: [],
      references_cut: false,
    },
    {
      path: "/Users/dev/work/storefront/design/cart/index.html",
      kind: "web_page",
      title: null,
      agent: "codex",
      session_id: "s2",
      project_id: "/Users/dev/work/storefront",
      written_at: now - 55 * MINUTE,
      created: true,
      source: "agent_write",
      prompt: "给购物车加上数量上限",
      missing: false,
      references: [
        { path: "/Users/dev/work/storefront/design/cart/checkout.html", missing: false },
        { path: "/Users/dev/work/storefront/design/cart/style.css", missing: false },
        { path: "/Users/dev/work/storefront/design/cart/cart.js", missing: false },
        { path: "/Users/dev/work/storefront/design/cart/limit.png", missing: true },
      ],
      references_cut: false,
    },
    {
      path: "/Users/dev/work/billing/exports/invoices-by-month.csv",
      kind: "spreadsheet",
      title: null,
      agent: "claude-code",
      session_id: "s3",
      project_id: "/Users/dev/work/billing",
      written_at: now - 3 * 24 * 60 * MINUTE,
      created: false,
      source: "agent_write",
      prompt: null,
      missing: true,
      references: [],
      references_cut: false,
    },
  ],
  sources: [
    {
      agent: "claude-code",
      files: 14,
      sessions: 4,
      versions: [{ name: "2.1.328", count: 4 }],
      unknown_records: [],
      unknown_metadata: [{ name: "permission-mode", count: 7 }],
      last_synced: now,
      last_complete_sync: now,
      unreadable: [],
    },
    {
      agent: "codex",
      files: 1,
      sessions: 1,
      versions: [],
      unknown_records: [{ name: "turn_context", count: 2 }],
      unknown_metadata: [],
      last_synced: null,
      last_complete_sync: null,
      unreadable: [
        {
          path: "/Users/dev/.codex/sessions/2026/11",
          problem: { code: "system" as const, detail: "Permission denied (os error 13)" },
          permission_denied: true,
        },
      ],
    },
  ],
  locations: [
    { agent: "claude-code", path: "/Users/dev/.claude/projects", status: { kind: "found" } },
    { agent: "codex", path: "/Users/dev/.codex/sessions", status: { kind: "found" } },
  ],
  home: "/Users/dev",
  excludedDirs: [],
  // As the engine counts the conversations started in each project directory or below it.
  conversationsUnder: { "/Users/dev/work/storefront": 2, "/Users/dev/work/billing": 1 },
  pickedDirectory: "/Users/dev/work/billing",
  sync: { state: "synced", at: now },
};

/** A sync that stopped on `detail`, the failing system's own words, as the shell reports it. */
export function failedSync(detail: string, retryable = true) {
  return {
    state: "failed",
    reason: { code: "store", reason: { code: "system", detail } },
    retryable,
    recovery: null,
  } satisfies SyncState;
}

/** A finished sync that could not read `path`, as the shell reports it. */
export function syncedWithErrors(path: string, reason: string, count = 1) {
  const unread = {
    path,
    agent: "claude-code",
    agents: ["claude-code"],
    problem: { code: "system" as const, detail: reason },
    count,
    quarantined: false,
    retried: true,
  };
  return { state: "synced_with_errors", at: null, unread } satisfies SyncState;
}

/**
 * 要处理's row for `testData`'s conversation `sessionId`, whose turn ended `minutesAgo` minutes ago
 * as `state` says, as the engine lists it.
 */
export function endedTurn(
  sessionId: string,
  state: FakeAttention["state"],
  minutesAgo: number,
): FakeAttention {
  const session = testData.sessions.find((each) => each.session_id === sessionId)!;
  return {
    agent: session.agent,
    session_id: sessionId,
    state,
    at: now - minutesAgo * MINUTE,
    runtime_id: null,
  };
}

/**
 * A connection Catch has open to `testData`'s conversation `sessionId`, in a turn that started
 * `minutesAgo` minutes ago, and its row in 要处理: its agent works or, given `request`, waits for
 * the user.
 */
export function liveTurn(
  sessionId: string,
  minutesAgo: number,
  request?: { kind: string; title: string },
): { runtime: ChatSnapshot; row: FakeAttention } {
  const session = testData.sessions.find((each) => each.session_id === sessionId)!;
  const runtime: ChatSnapshot = {
    runtime_id: `live-${sessionId}`,
    agent: session.agent,
    session_id: sessionId,
    cwd: session.cwd ?? "",
    phase: "running",
    turn: 1,
    can_steer: false,
    streaming_entry_id: null,
    entries: [],
    requests: request ? [{ id: `${sessionId}-request`, ...request, choices: [], schema: null }] : [],
    error: null,
    auth_required: false,
    stop_reason: null,
  };
  const state: FakeAttention["state"] = request
    ? { kind: "waiting", request: request.kind, title: request.title }
    : { kind: "running" };
  const row = {
    agent: session.agent,
    session_id: sessionId,
    state,
    at: now - minutesAgo * MINUTE,
    runtime_id: runtime.runtime_id,
  };
  return { runtime, row };
}

/**
 * A connection Catch has open to `testData`'s conversation `sessionId`, ready for a prompt, as
 * `chatOpen` answers it; `fields` state the rest (its entries, phase, turn).
 */
export function readyRuntime(sessionId: string, fields: Partial<ChatSnapshot> = {}): ChatSnapshot {
  const session = testData.sessions.find((each) => each.session_id === sessionId)!;
  return {
    runtime_id: `runtime-${sessionId}`,
    agent: session.agent,
    session_id: sessionId,
    cwd: session.cwd ?? "",
    phase: "ready",
    turn: 0,
    can_steer: false,
    streaming_entry_id: null,
    entries: [],
    requests: [],
    error: null,
    auth_required: false,
    stop_reason: null,
    ...fields,
  };
}

/** A search's answer as the engine gives it: nothing but what `found` states. */
export function searchResults(found: Partial<SearchResults>): SearchResults {
  return { ...NO_RESULTS, ...found };
}

/**
 * Where `term` occurs in `text`, ignoring case, in characters, as a search answer marks it; for
 * writing a test's answer, not a copy of the engine's matching (several terms, merged ranges).
 */
export function highlights(text: string, term: string): [number, number][] {
  const chars = Array.from(text.toLowerCase());
  const sought = Array.from(term.toLowerCase());
  const found: [number, number][] = [];
  for (let start = 0; start + sought.length <= chars.length; start += 1) {
    if (sought.every((char, index) => chars[start + index] === char))
      found.push([start, start + sought.length]);
  }
  return found;
}

/**
 * What the engine answers for handing `testData`'s first conversation to another agent: the
 * context it writes, and a preview of the context as the user left it, with an id to start it by.
 */
export const handingOff = {
  sessionContext: { markdown: "> 登录页在 Safari 上白屏，帮我查一下原因。\n", masked: 0 },
  handoff: (_agent, _sessionId, target, text, cwd) => ({
    id: "handoff-1",
    target,
    cwd: cwd ?? testData.sessions[0]!.cwd ?? "",
    markdown: text.context,
    masked: 0,
  }),
} satisfies Pick<FakeData, "sessionContext" | "handoff">;

/**
 * What the engine answers once `changes` to project `projectId` are written, for a test to state
 * with `afterWrite`: the name and color show in its row, the purpose in its overview as the user's,
 * and hiding moves it between `projects` and `hiddenProjects`. Blank text, or none, puts back what
 * Catch finds by itself, which is the project as `found` gives it; a project shown again takes its
 * place in `found`'s order.
 */
export function editedProject(
  data: FakeData,
  projectId: string,
  changes: readonly ProjectChange[],
  found: Pick<FakeData, "projects" | "overviews"> = testData,
) {
  const shown = data.projects.some((project) => project.id === projectId);
  let project = [...data.projects, ...(data.hiddenProjects ?? [])].find((each) => each.id === projectId);
  if (project === undefined) throw new Error(`${projectId} is a project of the test's data`);
  const original = found.projects.find((each) => each.id === projectId);
  let hidden = !shown;
  for (const change of changes) {
    const text = change.kind === "hidden" ? "" : (change.value?.trim() ?? "");
    if (change.kind === "name") project = { ...project, name: text || (original?.name ?? project.name) };
    else if (change.kind === "color") project = { ...project, color: change.value ?? null };
    else if (change.kind === "purpose") {
      project = { ...project, purpose: text || null };
      const purpose = text
        ? { text, source: "edited" as const }
        : (found.overviews?.[projectId]?.purpose ?? null);
      data.overviews = { ...data.overviews, [projectId]: { ...data.overviews?.[projectId], purpose } };
    } else hidden = change.value;
  }
  const others = (list: Project[] | undefined) => (list ?? []).filter((each) => each.id !== projectId);
  const order = (each: Project) => {
    const index = found.projects.findIndex((candidate) => candidate.id === each.id);
    return index === -1 ? Infinity : index;
  };
  data.projects = hidden
    ? others(data.projects)
    : [...others(data.projects), project].sort((a, b) => order(a) - order(b));
  data.hiddenProjects = hidden ? [...others(data.hiddenProjects), project] : others(data.hiddenProjects);
}
