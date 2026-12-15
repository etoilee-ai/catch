import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { ApiProvider, type ChatEntry } from "../src/api";
import { createFakeApi } from "./support/fakeApi";
import { ToolInvocation } from "../src/features/projects/conversation/ToolInvocation";
import { LocaleProvider } from "../src/lib/LocaleProvider";
import { testData } from "./fixture";
import { sentenceText } from "./support/technicalDetails";

afterEach(cleanup);

const entry: ChatEntry = {
  id: "tool",
  kind: "tool",
  title: "Run tests",
  text: "",
  status: "completed",
  detail_bytes: 0,
  unavailable_bytes: 0,
  paths: [],
  at: null,
  tool: { kind: "execute", name: "Bash", command: "npm test" },
};

it("shows a visible copied result and clears it if the next copy fails", async () => {
  const api = createFakeApi(testData);
  vi.spyOn(api, "chatCopy")
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce({ kind: "failed", message: "clipboard unavailable" });
  render(
    <LocaleProvider systemLanguage="zh">
      <ApiProvider api={api}>
        <ToolInvocation entry={entry} />
      </ApiProvider>
    </LocaleProvider>,
  );
  fireEvent.click(screen.getByText("原始调用"));
  fireEvent.click(screen.getByRole("button", { name: "复制调用（脱敏）" }));
  const copied = await screen.findByRole("button", { name: "已复制（脱敏）" });
  expect(copied.textContent).toBe("已复制（脱敏）");
  fireEvent.click(copied);
  expect(sentenceText(await screen.findByRole("alert"))).toBe("这次操作未能完成。请重试。");
  expect(screen.getByRole("button", { name: "复制调用（脱敏）" })).toHaveProperty("disabled", false);
  expect(screen.queryByRole("button", { name: "已复制（脱敏）" })).toBeNull();
});

it("keeps a pending copy from being submitted again", async () => {
  const api = createFakeApi(testData);
  let done!: () => void;
  const copy = vi.spyOn(api, "chatCopy").mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        done = resolve;
      }),
  );
  render(
    <LocaleProvider systemLanguage="zh">
      <ApiProvider api={api}>
        <ToolInvocation entry={entry} />
      </ApiProvider>
    </LocaleProvider>,
  );
  fireEvent.click(screen.getByText("原始调用"));
  const button = screen.getByRole("button", { name: "复制调用（脱敏）" });
  fireEvent.click(button);
  expect(button.getAttribute("aria-disabled")).toBe("true");
  expect(button.getAttribute("aria-busy")).toBe("true");
  fireEvent.click(button);
  expect(copy).toHaveBeenCalledOnce();
  await act(async () => done());
  expect(await screen.findByRole("button", { name: "已复制（脱敏）" })).toHaveProperty("disabled", false);
});
