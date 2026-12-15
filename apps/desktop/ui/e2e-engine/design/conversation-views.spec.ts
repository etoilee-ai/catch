// The streaming conversation's layout and reading views on the real engine: the recorded Codex
// history, and the scripted agent's review turn (a three-file edit, then a failed test run) when
// the conversation is continued.
import { expectVerticallyAligned } from "../support/alignment";
import { focusWithKeyboard } from "../keyboard-focus";
import { composer, continueHere, send } from "../support/chat";
import { openStreamingConversation } from "./sample";
import { expect, test } from "./test";

/** The recorded work of the second turn, as compact mode folds it. */
const work = "工具调用 3 次 · 运行命令 1 次 · 写入 1 个文件";
/** The reply Codex recorded while it was still working (not final). */
const interim =
  "正在把 readFileSync 换成 readline。41 个测试通过，2 个和旧格式有关的用例待确认，结果写进了测试报告。";
/** The final reply of that turn. */
const final = /^方案写在 docs\/adapter-streaming\.md。正在把 readFileSync 换成逐行读取的 stream/;

test("the focus icon expands the conversation and restores its split view", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 800 });
  await page.goto("/");
  await openStreamingConversation(page);
  const first = page.getByRole("button", { name: /^把 Codex 适配器改成流式读取/ });
  const compact = page.getByRole("radio", { name: "精简", exact: true });
  await compact.click();
  const focus = page.getByRole("button", { name: "专注对话", exact: true });
  await focusWithKeyboard(focus);
  await expect(page.getByRole("tooltip", { name: "专注对话", exact: true })).toBeVisible();
  await page.keyboard.press("Enter");

  const restore = page.getByRole("button", { name: "还原分栏", exact: true });
  await expect(restore).toBeFocused();
  await expect(first).toBeHidden();
  await expect(compact).toBeChecked();
  const close = page.getByRole("button", { name: "关闭，回到时间轴", exact: true });
  await expectVerticallyAligned(restore, close);
  await page.keyboard.press("Enter");
  await expect(focus).toBeFocused();
  await expect(first).toBeVisible();
  await expect(compact).toBeChecked();
});

test("a narrow conversation can switch to its list without closing the pane", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 650 });
  await page.goto("/");
  await openStreamingConversation(page);
  const first = page.getByRole("button", { name: /^把 Codex 适配器改成流式读取/ });
  const close = page.getByRole("button", { name: "关闭，回到时间轴", exact: true });
  await expect(close).toBeInViewport();
  await expect(first).toBeHidden();
  await page.getByRole("button", { name: "会话列表", exact: true }).click();
  await expect(first).toBeVisible();
  await expect(close).toBeHidden();
  await page.getByRole("button", { name: "回到对话", exact: true }).click();
  await expect(close).toBeInViewport();
  await page.getByRole("button", { name: "会话列表", exact: true }).click();
  // The plan the conversation wrote, listed under it.
  await page.getByRole("button", { name: /^Codex 适配器流式读取方案/ }).click();
  await page.setViewportSize({ width: 720, height: 650 });
  const openFile = page.getByRole("button", { name: "用默认应用打开", exact: true });
  await expect(openFile).toBeInViewport();
  await focusWithKeyboard(openFile);
  await expect(page.getByRole("tooltip", { name: "用默认应用打开" })).toBeVisible();
  await page.locator(".preview-conversation").click();
  await expect(close).toBeInViewport();
});

test("compact mode keeps failures and opens a line diff for the turn", async ({ page }) => {
  await page.goto("/");
  await openStreamingConversation(page);
  await continueHere(page);
  await send(page, "please review the change");
  await expect(page.getByText("Switched codex.mjs to streaming reads.", { exact: true })).toBeVisible();
  await expect(page.getByRole("radio", { name: "精简", exact: true })).toBeChecked();
  const invocation = page.getByText("Edit codex.mjs", { exact: true });
  await expect(invocation).toHaveCount(0);
  // The recorded turn's npm test failed too; this turn's is the last.
  const failedTool = page.locator("details.message-tool[data-failed]").last();
  await expect(failedTool.locator("summary").first()).toContainText("失败");
  const failedOutput = page.getByText("2 old-format cases failed.", { exact: true });
  await expect(failedOutput).toBeVisible();
  await expect(failedTool.getByRole("button", { name: "复制（脱敏）", exact: true })).toBeVisible();
  await failedTool.locator("summary").first().click();
  await expect(failedOutput).toBeHidden();
  await failedTool.locator("summary").first().click();
  await expect(failedOutput).toBeVisible();
  const tools = page.locator("details.tool-run").filter({ hasText: "修改文件 1 次" }).last();
  await tools.locator(":scope > summary").click();
  const edit = tools.locator("details.message-tool").first();
  await expect(edit.locator("summary").first()).toContainText("修改文件");
  await edit.locator("summary").first().click();
  await expect(edit.getByRole("button", { name: "展开完整输出" })).toBeVisible();
  await expect(invocation).toBeHidden();
  await edit.getByText("原始调用", { exact: true }).click();
  await expect(invocation).toBeVisible();
  await tools.locator(":scope > summary").click();
  await expect(invocation).toHaveCount(0);
  await page.getByText("查看本轮变更", { exact: true }).click();
  // The file left as it was is not a change; the one created empty is.
  await expect(page.getByText("本轮变更 · 2 个文件", { exact: true })).toBeVisible();
  const changes = page.locator(".turn-changes");
  await expect(changes.getByText("created-empty.txt", { exact: true })).toBeVisible();
  await expect(changes.getByText("unchanged.txt", { exact: true })).toHaveCount(0);
  await expect(
    changes
      .locator("[data-line-type=change-addition]")
      .filter({ hasText: "const stream = createReadStream" }),
  ).toBeVisible();
  await expect(
    changes.locator("[data-line-type=change-deletion]").filter({ hasText: "const records = readFileSync" }),
  ).toBeVisible();
});

test("defaults history and the connected conversation to compact without a choice", async ({ page }) => {
  await page.goto("/");
  await openStreamingConversation(page);
  const compact = page.getByRole("radio", { name: "精简", exact: true });
  await expect(compact).toBeChecked();
  await expect(page.getByText(work, { exact: true })).toBeVisible();
  await expect(page.getByText(interim, { exact: true })).toHaveCount(0);
  await expect(page.getByText(final)).toBeVisible();
  await continueHere(page);
  await expect(compact).toBeChecked();
  await expect(page.getByText(work, { exact: true })).toBeVisible();
  await expect(page.getByText(interim, { exact: true })).toHaveCount(0);
});

for (const choice of ["只看我说的", "完整"]) {
  test(`keeps the explicitly chosen ${choice} view when connecting`, async ({ page }) => {
    await page.goto("/");
    await openStreamingConversation(page);
    const view = page.getByRole("radio", { name: choice, exact: true });
    await view.click();
    await page.getByRole("button", { name: "接着做", exact: true }).click();
    await expect(composer(page)).toBeVisible();
    await expect(view).toBeChecked();
    const reply = page.getByText(interim, { exact: true });
    if (choice === "完整") await expect(reply).toBeVisible();
    else await expect(reply).toHaveCount(0);
  });
}
