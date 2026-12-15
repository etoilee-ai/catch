import { detailReader } from "./support/chatDetail";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { LocaleProvider } from "../src/lib/LocaleProvider";
import { TurnChanges } from "../src/features/projects/conversation/TurnChanges";

afterEach(cleanup);
it("keys open turn review by actual detail revisions and passes them to the reader", async () => {
  const load = vi.fn<(id: string, revision?: string) => Promise<string>>(async (_id, revision) =>
    JSON.stringify([
      {
        type: "diff",
        path: "file.ts",
        oldText: "old\n",
        newText: revision === "1" ? "A\n" : "B\n",
      },
    ]),
  );
  const client = new QueryClient();
  const page = (revision: string) => (
    <LocaleProvider systemLanguage="zh">
      <QueryClientProvider client={client}>
        <TurnChanges
          scope={{ agent: "codex", sessionId: "s", runtimeId: "r" }}
          tools={[{ id: "tool", detail_revision: revision }]}
          load={detailReader(load)}
        />
      </QueryClientProvider>
    </LocaleProvider>
  );
  const view = render(page("1"));
  const details = view.container.querySelector("details")!;
  details.open = true;
  fireEvent(details, new Event("toggle"));
  await waitFor(() => expect(load).toHaveBeenCalledWith("tool", "1"));
  await screen.findByText("A");
  view.rerender(page("1"));
  expect(load).toHaveBeenCalledTimes(1);
  view.rerender(page("2"));
  await waitFor(() => expect(load).toHaveBeenLastCalledWith("tool", "2"));
  await screen.findByText("B");
  expect(load).toHaveBeenCalledTimes(2);
  expect(view.container.querySelector("details")).toBe(details);
});

vi.mock("../src/features/projects/conversation/PierreDiff", () => import("./support/plainDiff"));
