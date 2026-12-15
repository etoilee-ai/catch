import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { testData } from "./fixture";
import { openProject, rail, renderApp } from "./renderApp";

afterEach(cleanup);

it("dismisses history only when the new search succeeds without the session", async () => {
  const session = testData.sessions[0]!;
  renderApp({
    ...testData,
    searchConversations: (query: string) => {
      if (query === "fail") throw { kind: "failed", message: "offline" };
      return query === "Safari" ? [{ session, matches: 1 }] : [];
    },
  });
  await openProject("storefront");
  fireEvent.click(await screen.findByRole("button", { name: /^登录页在 Safari/ }));
  const pane = await screen.findByRole("region", { name: "对话" });
  const search = screen.getByRole("searchbox", { name: "搜索对话" });
  fireEvent.change(search, { target: { value: "Safari" } });
  await screen.findByText("1 处");
  expect(pane.isConnected).toBe(true);
  fireEvent.change(search, { target: { value: "fail" } });
  await screen.findByText("没能搜索");
  expect(pane.isConnected).toBe(true);
  fireEvent.change(search, { target: { value: "unrelated" } });
  await waitFor(() => expect(pane.isConnected).toBe(false));
});

it("keeps a matching file but never reopens a filtered-out preview on clear", async () => {
  const file = testData.artifacts![0]!;
  renderApp({
    ...testData,
    searchArtifacts: (term: string) =>
      term === "Safari"
        ? [{ ...file, name: file.title!, body: null, highlights: [[0, 6] as [number, number]] }]
        : [],
  });
  fireEvent.click(within(rail()).getByRole("button", { name: "资料" }));
  fireEvent.click(await screen.findByRole("button", { name: "Safari 白屏排查记录" }));
  const pane = await screen.findByRole("region", { name: "资料预览" });
  const search = screen.getByRole("searchbox", { name: "搜索资料" });
  search.focus();
  fireEvent.change(search, { target: { value: "Safari" } });
  await screen.findByText("1 份资料");
  expect(pane.isConnected).toBe(true);
  fireEvent.change(search, { target: { value: "unrelated" } });
  await screen.findByText("0 份资料");
  await waitFor(() => expect(pane.isConnected).toBe(false));
  expect(document.activeElement).toBe(search);
  fireEvent.change(search, { target: { value: "" } });
  expect(screen.queryByRole("region", { name: "资料预览" })).toBeNull();
});
