import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { testData } from "./fixture";
import { renderApp } from "./renderApp";
import { createFakeApi, type FakeData } from "./support/fakeApi";

// jsdom has no viewport measurements; every transcript row is drawn, as a tall enough pane would.
vi.mock(
  "../src/features/projects/conversation/useTranscriptVirtualizer",
  () => import("./support/virtualizer"),
);

afterEach(cleanup);

const open = async () => fireEvent.click(await screen.findByRole("button", { name: /^登录页在 Safari/ }));
/** The ▾ beside 接着做, opened: the other ways to go on with the conversation. */
const more = async () => {
  fireEvent.click(await screen.findByRole("button", { name: "换个 Agent 接着做或复制上下文" }));
  return screen.getByRole("menu");
};

it("copies the context with its masking note, and copies nothing once its pane closed", async () => {
  // The engine writes the conversation's context and masks two secrets in it.
  const data: FakeData = {
    ...testData,
    sessionContext: { markdown: "> 登录页在 Safari 上白屏\n", masked: 2 },
  };
  const api = createFakeApi(data);
  const copied = vi.fn<typeof api.chatCopy>(async () => {});
  let release = () => {};
  const slow: typeof api.sessionContext = (...args) =>
    new Promise((done) => {
      release = () => done(api.sessionContext(...args));
    });
  renderApp(data, "zh", { ...api, chatCopy: copied, sessionContext: slow });
  await open();
  fireEvent.click(within(await more()).getByRole("menuitem", { name: "复制上下文" }));
  await screen.findByText("正在复制对话上下文");
  release();
  expect(await screen.findByText(/^已复制对话上下文。已打码 2 处，粘贴前请检查$/)).toBeTruthy();
  expect(copied.mock.calls).toEqual([["> 登录页在 Safari 上白屏\n"]]);

  fireEvent.click(within(await more()).getByRole("menuitem", { name: "复制上下文" }));
  await screen.findByText("正在复制对话上下文");
  fireEvent.click(screen.getByRole("button", { name: "关闭，回到时间轴" }));
  release();
  await new Promise((settled) => setTimeout(settled, 0));
  expect(copied).toHaveBeenCalledTimes(1);
});
