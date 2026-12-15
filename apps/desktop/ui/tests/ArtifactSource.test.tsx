import { cleanup, fireEvent, screen, within, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ChatEntry } from "../src/api";
import { useSourceEntryId } from "../src/features/projects/conversation/SourceHistoryNotice";
import { ConversationPane } from "../src/features/projects/conversation/ConversationPane";
import {
  artifactEntryId,
  artifactRowId,
  projectTranscript,
} from "../src/features/projects/conversation/transcriptRows";
import { readyRuntime, testData } from "./fixture";
import { createFakeApi } from "./support/fakeApi";
import { renderWithProviders } from "./support/renderWithProviders";

vi.mock(
  "../src/features/projects/conversation/useTranscriptVirtualizer",
  () => import("./support/virtualizer"),
);
afterEach(cleanup);

const artifact = { ...testData.artifacts![0]!, path: "/w/docs/report.md", written_at: 1_000 };
const entry = (
  id: string,
  at: number,
  paths: string[] = [],
  kind: ChatEntry["kind"] = "tool",
): ChatEntry => ({
  id,
  kind,
  title: id,
  text: id,
  at,
  paths,
  status: "completed",
  detail_bytes: 0,
  unavailable_bytes: 0,
});
const entries = [
  entry("request", 100, [], "user"),
  entry("earlier-write", 500, [artifact.path]),
  entry("same-name-elsewhere", 1_002, ["/w/other/report.md"]),
  entry("current-write", 1_005, [artifact.path]),
  entry("later-read", 2_000, [artifact.path]),
  entry("reply", 2_100, [], "assistant"),
];

it.each(["compact", "all", "mine"] as const)("reveals the card's recorded write in %s mode", (mode) => {
  const id = artifactEntryId(entries, artifact);
  expect(id).toBe("current-write");
  const rows = projectTranscript(entries, [artifact], mode, false, id, undefined, undefined, artifact.path);
  const row = rows.find((each) => each.artifacts.some((card) => card.path === artifact.path));
  expect(row?.id).toBe(artifactRowId(artifact.path));
  expect(rows[rows.indexOf(row!) - 1]?.entries.map((each) => each.id)).toEqual(["current-write"]);
  expect(row?.entries).toEqual([]);
  expect(row?.toolRun).toBeUndefined();
});

it("uses the embedded image's owner, matching the card's placement", () => {
  const image = {
    ...entry("image", 1_005, [artifact.path], "image"),
    image: { sender: "assistant" as const, message_id: "reply" },
  };
  const history = [entry("reply", 900, [], "assistant"), image];
  expect(artifactEntryId(history, artifact)).toBe("reply");
  expect(projectTranscript(history, [artifact], "all", false)[0]?.artifacts).toEqual([artifact]);
});

it("measures cards separately when several follow the same long reply", () => {
  const other = { ...artifact, path: "/w/other/report.md" };
  const reply = entry("long-reply", 1_005, [artifact.path, other.path], "assistant");
  reply.text = "Long recorded reply. ".repeat(500);
  const normal = projectTranscript([reply], [artifact, other], "all", false);
  expect(normal).toHaveLength(1);
  expect(normal[0]?.artifacts).toEqual([artifact, other]);
  const located = projectTranscript(
    [reply],
    [artifact, other],
    "all",
    false,
    reply.id,
    undefined,
    undefined,
    artifact.path,
  );
  expect(located.map((row) => row.id)).toEqual([
    reply.id,
    artifactRowId(artifact.path),
    artifactRowId(other.path),
  ]);
  expect(located[1]?.entries).toEqual([]);
  expect(located[1]?.artifacts).toEqual([artifact]);
});

function pane(artifacts = [artifact], ready = true, path = artifact.path) {
  return (
    <ConversationPane
      agent={artifact.agent}
      sessionId={artifact.session_id}
      source={{ kind: "artifact", path }}
      artifacts={artifacts}
      artifactsReady={ready}
      span=""
      onPreview={() => {}}
      onConnected={() => {}}
      onFocusRuntimeChange={() => {}}
      onSessionKnown={() => {}}
      onClose={() => {}}
    />
  );
}

function api(history = entries, connected = false) {
  return createFakeApi({
    ...testData,
    runtimes: connected
      ? [readyRuntime(artifact.session_id, { entries: [entry("live reply", 2_200, [], "assistant")] })]
      : [],
    histories: [
      {
        agent: artifact.agent,
        session_id: artifact.session_id,
        cwd: "/w",
        entries: history,
        source_available: true,
        notice: null,
      },
    ],
  });
}

it("highlights only the requested artifact and waits for its metadata", async () => {
  const view = renderWithProviders(pane([], false), { api: api() });
  await screen.findByText("reply");
  expect(screen.queryByText(/这份资料已无法定位/)).toBeNull();
  const other = { ...artifact, path: "/w/other/report.md", title: "另一个报告" };
  view.rerender(pane([artifact, other]));
  const card = await screen.findByRole("button", { name: new RegExp(artifact.title!) });
  expect(card.getAttribute("data-artifact-target")).toBe("true");
  expect(card.closest(".transcript-row")?.previousElementSibling?.textContent).toContain("current-write");
  expect(card.closest(".transcript-row")?.getAttribute("data-prompt-target")).toBeNull();
  expect(screen.getByRole("button", { name: /另一个报告/ }).getAttribute("data-artifact-target")).toBeNull();
  view.rerender(pane([artifact, other], true, other.path));
  expect(
    (await screen.findByRole("button", { name: /另一个报告/ })).getAttribute("data-artifact-target"),
  ).toBe("true");
});

it("keeps the conversation readable and explains an unavailable source", async () => {
  renderWithProviders(pane(), { api: api([]) });
  expect(await screen.findByText(/这份资料已无法定位/)).toBeTruthy();
  expect(
    within(screen.getByRole("region", { name: "对话" })).getByRole("button", { name: "在对话中查找" }),
  ).toBeTruthy();
});

it("keeps the located card while finding another message in user-only mode", async () => {
  renderWithProviders(pane(), { api: api() });
  await screen.findByRole("button", { name: new RegExp(artifact.title!) });
  fireEvent.click(screen.getByRole("radio", { name: "只看我说的" }));
  fireEvent.click(screen.getByRole("button", { name: "在对话中查找" }));
  fireEvent.change(screen.getByRole("searchbox", { name: "在对话中查找" }), {
    target: { value: "request" },
  });
  expect(screen.getByRole("button", { name: new RegExp(artifact.title!) })).toBeTruthy();
  expect(screen.getByText("request").closest(".transcript-row")?.getAttribute("data-find-match")).toBe(
    "true",
  );
  expect(screen.getByRole("radio", { name: "只看我说的" }).getAttribute("aria-checked")).toBe("true");
  expect(screen.queryByText("earlier-write")).toBeNull();
});

it("locates the recorded artifact before offering the existing live conversation", async () => {
  renderWithProviders(pane(), { api: api(entries, true) });
  const card = await screen.findByRole("button", { name: new RegExp(artifact.title!) });
  expect(card.getAttribute("data-artifact-target")).toBe("true");
  expect(screen.queryByRole("textbox", { name: "给 Agent 的消息" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "查看实时对话" }));
  expect(await screen.findByRole("textbox", { name: "给 Agent 的消息" })).toBeTruthy();
  expect(screen.queryByText("current-write")).toBeNull();
});

it("a selected write locates its exact record rather than the file's latest write", () => {
  const history = [entry("1/2/tool", 500, [artifact.path]), entry("1/20/tool", 1_000, [artifact.path])];
  const { result } = renderHook(() =>
    useSourceEntryId(history, [artifact], { kind: "artifact", path: artifact.path, recordId: "1/2" }),
  );
  expect(result.current).toBe("1/2/tool");
});

it("a selected write never guesses a location from its time or another file's name", () => {
  const history = [
    entry("1/2/tool", 1_000, ["/w/other/report.md"]),
    entry("1/20/tool", 1_000, [artifact.path]),
  ];
  const { result } = renderHook(() =>
    useSourceEntryId(history, [artifact], { kind: "artifact", path: artifact.path, recordId: "1/2" }),
  );
  expect(result.current).toBeUndefined();
});

it("locates the tool when the same record also contains a file-write notice", () => {
  const tool = { ...entry("source/tool", 1_000, [artifact.path]), source_aliases: ["1/2"] };
  const notice = entry("1/2/0", 1_000, [artifact.path], "notice");
  const { result } = renderHook(() =>
    useSourceEntryId([tool, notice], [artifact], { kind: "artifact", path: artifact.path, recordId: "1/2" }),
  );
  expect(result.current).toBe(tool.id);
});
