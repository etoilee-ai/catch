import { cleanup, fireEvent, screen, within, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ArtifactChange, ArtifactHistory, ArtifactWrite } from "../src/api";
import { ArtifactWriteHistory } from "../src/widgets/ArtifactWriteHistory";
import { testData } from "./fixture";
import { openProject, renderApp } from "./renderApp";
import { createFakeApi } from "./support/fakeApi";
import { renderWithProviders } from "./support/renderWithProviders";

afterEach(cleanup);
const artifact = testData.artifacts![0]!;
const write = (action: ArtifactWrite["action"], recordId: string, prompt: string): ArtifactWrite => ({
  agent: artifact.agent,
  session_id: artifact.session_id,
  project_id: artifact.project_id,
  title: "写产品需求",
  at: artifact.written_at,
  action,
  path: artifact.path,
  record_id: recordId,
  prompt,
});
function render(writes: ArtifactWrite[], changes: ArtifactChange[] = []) {
  const data = {
    ...testData,
    artifactChanges: { [artifact.path]: changes },
    artifactHistories: { [artifact.path]: { writes, more: 0, left_out: 0 } },
  };
  const api = createFakeApi(data);
  const onOpen = vi.fn<(trigger: HTMLButtonElement, write?: ArtifactWrite) => void>();
  vi.spyOn(api, "artifactHistory");
  vi.spyOn(api, "artifactChanges");
  renderWithProviders(<ArtifactWriteHistory artifact={artifact} onOpen={onOpen} />, { api });
  return { api, onOpen };
}

it.each([{ writes: [] }, { writes: [write("created", "1/1", "写一份方案")] }])(
  "hides history when there are no modifications: %j",
  async ({ writes }) => {
    const { api } = render(writes);
    await waitFor(() => expect(api.artifactHistory).toHaveBeenCalledWith(artifact.path));
    await waitFor(() => expect(screen.queryByLabelText("正在读取修改记录")).toBeNull());
    expect(screen.queryByRole("button", { name: "修改记录" })).toBeNull();
  },
);

it("opens the write selected, including earlier writes from the same conversation", async () => {
  const modified = write("modified", "1/5", "支持其他 Agent");
  const created = write("created", "1/2", "写一份正式 PRD");
  const { onOpen } = render([modified, created]);
  fireEvent.click(await screen.findByRole("button", { name: "修改记录" }));
  const history = within(screen.getByRole("region", { name: "修改记录" }));
  fireEvent.click(screen.getByRole("button", { name: "记录范围" }));
  expect(screen.getByText("2 次写入 · 1 个对话")).toBeTruthy();
  fireEvent.click(history.getByRole("button", { name: /查看原对话.*创建/ }));
  expect(onOpen).toHaveBeenCalledWith(expect.any(HTMLButtonElement), created);
});

it("closes with Escape before the preview, and restores trigger focus", async () => {
  render([write("modified", "1/5", "支持其他 Agent")]);
  const button = await screen.findByRole("button", { name: "修改记录" });
  fireEvent.click(button);
  expect(screen.getByRole("region", { name: "修改记录" })).toBeTruthy();
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  expect(screen.queryByRole("region", { name: "修改记录" })).toBeNull();
  expect(document.activeElement).toBe(button);
});

it("keeps the entry hidden while its first read is still pending", async () => {
  let release!: (history: ArtifactHistory) => void;
  const pending = new Promise<ArtifactHistory>((resolve) => {
    release = resolve;
  });
  const api = createFakeApi({ ...testData, artifactHistories: { [artifact.path]: () => pending } });
  renderWithProviders(<ArtifactWriteHistory artifact={artifact} onOpen={() => {}} />, { api });
  expect(screen.queryByRole("button", { name: "修改记录" })).toBeNull();
  release({ writes: [write("modified", "1/5", "支持其他 Agent")], left_out: 0, more: 0 });
  expect(await screen.findByRole("button", { name: "修改记录" })).toBeTruthy();
});

it("opens an earlier writer in its own project from the project artifact preview", async () => {
  const session = testData.sessions.find(
    (item) => item.project_id !== artifact.project_id && item.project_id !== "",
  )!;
  const earlier = {
    ...write("modified", "2/4", "Update this document"),
    agent: session.agent,
    session_id: session.session_id,
    project_id: session.project_id,
  };
  const data = {
    ...testData,
    artifactHistories: { [artifact.path]: { writes: [earlier], left_out: 0, more: 0 } },
  };
  renderApp(data, "zh", createFakeApi(data));
  await openProject("storefront");
  fireEvent.click(await screen.findByRole("button", { name: /^Safari 白屏排查记录/ }));
  const preview = within(await screen.findByRole("region", { name: "资料预览" }));
  fireEvent.click(await preview.findByRole("button", { name: "修改记录" }));
  fireEvent.click(preview.getByRole("button", { name: /查看原对话.*修改/ }));
  expect(await screen.findByRole("heading", { name: "billing" })).toBeTruthy();
});

it("reads patches on demand, shares repeated requests and matches writes by record and original path", async () => {
  const later = write("modified", "3/7", "支持其他 Agent");
  const earlier = write("modified", "3/6", "支持其他 Agent");
  const change = {
    record_id: earlier.record_id,
    path: earlier.path,
    added: 1,
    removed: 1,
    truncated: true,
    masked: true,
    hunks: [["-old", "+new"]],
  };
  const { api, onOpen } = render(
    [later, earlier],
    [{ ...change, record_id: later.record_id, path: "/another.md" }, change],
  );
  const toggle = await screen.findByRole("button", { name: "修改记录" });
  expect(api.artifactChanges).not.toHaveBeenCalled();
  fireEvent.click(toggle);
  const panel = within(screen.getByRole("region", { name: "修改记录" }));
  expect(await panel.findByText("new")).toBeTruthy();
  expect(api.artifactChanges).toHaveBeenCalledWith(artifact.path);
  expect(panel.getAllByText("写产品需求")).toHaveLength(1);
  expect(panel.getAllByText("支持其他 Agent")).toHaveLength(1);
  expect(panel.getByText(/没有可预览的变更/)).toBeTruthy();
  fireEvent.click(panel.getByRole("button", { name: /查看变更/ }));
  expect(panel.getByText("old")).toBeTruthy();
  expect(panel.getByText("敏感信息已脱敏")).toBeTruthy();
  expect(panel.getByText(/仅显示开头部分/)).toBeTruthy();
  expect(onOpen).not.toHaveBeenCalled();
  fireEvent.click(panel.getByRole("button", { name: /收起变更/ }));
  expect(panel.queryByText("old")).toBeNull();
  fireEvent.click(panel.getAllByRole("button", { name: /查看原对话/ })[0]!);
  expect(onOpen).toHaveBeenCalledWith(toggle, later);
});

it("keeps identical prompts from different sessions separate", async () => {
  const first = write("created", "2/1", "写产品说明");
  const second = { ...write("modified", "3/4", "写产品说明"), session_id: "second" };
  render([second, first]);
  fireEvent.click(await screen.findByRole("button", { name: "修改记录" }));
  expect(screen.getAllByText("写产品说明")).toHaveLength(2);
  expect(screen.getAllByText("写产品需求")).toHaveLength(2);
});

it("groups dates in local time and keeps one request across midnight", async () => {
  const at = new Date(2026, 11, 12, 0, 5).getTime();
  const writes = [0, 7, 9, 14].map((mins, i) => ({
    ...write(i === 3 ? "created" : "modified", String(i), "这次的要求"),
    at: at - mins * 60000,
  }));
  render(writes);
  fireEvent.click(await screen.findByRole("button", { name: "修改记录" }));
  expect(screen.getByText(/12 月 12 日$/)).toBeTruthy();
  expect(screen.getByText(/12 月 11 日$/)).toBeTruthy();
  expect(screen.getByText("00:05")).toBeTruthy();
  expect(screen.getByText("23:58")).toBeTruthy();
  expect(screen.getByText("这次的要求")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "预览" }));
  expect(screen.queryByRole("region", { name: "修改记录" })).toBeNull();
});
