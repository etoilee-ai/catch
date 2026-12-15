// Moving around a recorded conversation: its Markdown, its working directory and Git branch, find,
// the sub-agents Codex spawned from it and a relay to the archived conversation it continued.
import { focusWithKeyboard } from "../keyboard-focus";
import { continueHere, files, openConversation, titles } from "./conversation";
import { expect, setFaults, test } from "./test";

test("renders a PR link, emphasis, a table, and keyboard footnote navigation in the conversation", async ({
  page,
}) => {
  await openConversation(page, titles.markdown);

  const link = page.getByRole("link", { name: "PR #72 · 让会话浏览保持稳定" });
  await expect(link).toHaveAttribute("href", "https://github.com/example/catch/pull/72");
  await expect(link).toHaveCSS("text-decoration-line", "underline");
  const answer = page.getByRole("article").filter({ has: link });
  await expect(answer.locator("p").first()).toHaveCSS("white-space", "normal");
  await expect(page.locator(".message-said p").first()).toHaveCSS("white-space", "pre-wrap");
  await expect(answer.locator("strong")).toHaveText("可以 review");
  await expect(answer.getByRole("table").getByRole("cell", { name: "通过" })).toBeVisible();

  const reference = answer.getByRole("link", { name: "1", exact: true });
  const note = answer.getByRole("listitem").filter({ hasText: "Chromium 和 WebKit 端到端测试通过。" });
  await reference.press("Enter");
  await expect(note).toBeFocused();
  // Browsers can omit links from Tab navigation according to the system preference.
  await note.getByRole("link", { name: "返回脚注引用 1" }).press("Enter");
  await expect(reference).toBeFocused();
  await expect(page.getByRole("radio", { name: "精简" })).toBeChecked();
});

test("scrolls a wide Markdown table inside the narrow conversation pane", async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 720 });
  await openConversation(page, titles.markdown);

  const rightmost = page.getByRole("cell", { name: "Rightmost cell" });
  const table = page.getByRole("table").filter({ has: rightmost });
  const scrollArea = table.locator("..");
  await scrollArea.scrollIntoViewIfNeeded();
  // Rows measured after the scroll move the transcript (it keeps the reader's place as they size),
  // so the table's place is taken once two reads a moment apart agree.
  let initial: Awaited<ReturnType<typeof scrollArea.boundingBox>> | undefined;
  await expect
    .poll(
      async () => {
        const previous = initial;
        initial = await scrollArea.boundingBox();
        return previous !== undefined && JSON.stringify(initial) === JSON.stringify(previous);
      },
      { intervals: [250] },
    )
    .toBe(true);
  expect(initial).not.toBeNull();
  const overflow = await scrollArea.evaluate((element) => {
    const scroller = element as unknown as { clientWidth: number; scrollWidth: number };
    return scroller.scrollWidth - scroller.clientWidth;
  });
  expect(overflow).toBeGreaterThan(0);
  await expect(rightmost).not.toBeInViewport();
  await scrollArea.evaluate((element, offset) => {
    (element as unknown as { scrollLeft: number }).scrollLeft = offset;
  }, overflow);
  await expect(rightmost).toBeInViewport({ ratio: 1 });
  await expect.poll(() => scrollArea.boundingBox()).toEqual(initial);
});

test("wraps ordinary prose in Markdown table cells without horizontal scrolling", async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 720 });
  await openConversation(page, titles.markdown);
  const paragraph = page.getByRole("cell", { name: /^The conversation keeps its normal reading position/ });
  const table = page.getByRole("table").filter({ has: paragraph });
  const scrollArea = table.locator("..");
  await scrollArea.scrollIntoViewIfNeeded();
  const overflow = await scrollArea.evaluate((element) => {
    const scroller = element as unknown as { clientWidth: number; scrollWidth: number };
    return scroller.scrollWidth - scroller.clientWidth;
  });
  expect(overflow).toBe(0);
  await expect(paragraph).toBeInViewport({ ratio: 1 });
});

test("keeps the working directory and Git branch visible in split view", async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 720 });
  await openConversation(page, titles.directory);

  const navigation = page.locator(".conversation-navigation");
  const directory = navigation.locator(".conversation-cwd");
  // Claude Code records the branch it found the working directory on.
  const branch = navigation.getByText("main", { exact: true });
  await expect(directory).toHaveAttribute("title", /desktop-acceptance\/conversation-navigation$/);
  await expect(navigation).toBeInViewport({ ratio: 1 });
  await expect(directory).toBeInViewport({ ratio: 1 });
  await expect(branch).toBeInViewport({ ratio: 1 });
  const branchWidth = await branch.evaluate((element) => {
    const text = element as unknown as { clientWidth: number; scrollWidth: number };
    return text.scrollWidth - text.clientWidth;
  });
  expect(branchWidth).toBe(0);
});

test("find reveals an interim match temporarily without changing the selected view", async ({ page }) => {
  await openConversation(page, titles.streaming);
  const opener = page.getByRole("button", { name: "在对话中查找" });
  const input = page.getByRole("searchbox", { name: "在对话中查找" });
  // Codex's commentary before its final answer.
  const interim = page.getByText("正在把 readFileSync 换成 readline。", { exact: true });
  await expect(page.getByText(/^41 个测试通过/)).toBeVisible();
  await expect(interim).toHaveCount(0);
  await opener.focus();
  await opener.press("ControlOrMeta+f");
  await expect(input).toBeFocused();
  await input.fill("READFILESYNC");
  await expect(page.getByText("1 / 2 处", { exact: true })).toBeVisible();
  await input.press("Enter");
  await expect(page.getByText("2 / 2 处", { exact: true })).toBeVisible();
  await expect(interim).toBeInViewport();
  await expect(page.getByRole("radio", { name: "精简" })).toBeChecked();
  await input.press("Shift+Enter");
  await expect(interim).toHaveCount(0);
  await page.getByRole("button", { name: "下一个结果" }).click();
  await expect(input).toBeFocused();
  await page.getByRole("radio", { name: "只看我说的" }).click();
  await expect(interim).toBeInViewport();
  await input.press("Escape");
  await expect(opener).toBeFocused();
  await expect(interim).toHaveCount(0);
  await expect(page.getByRole("radio", { name: "只看我说的" })).toBeChecked();
});

test("looks up only the selected child history and labels delegated inputs", async ({ page }) => {
  await openConversation(page, titles.streaming);
  await expect(page.locator(".conversation-agent")).toHaveText("Codex");
  await expect(page.getByText("原记录可读", { exact: true })).toBeVisible();
  await expect(page.getByText("adapter-streaming", { exact: true })).toBeVisible();
  await expect(page.locator(".conversation-cwd")).toHaveText(/navigation$/);
  // The sub-agent Codex spawned, named by the nickname its thread records.
  const trigger = page.getByText("子会话 · 1", { exact: true });
  const branch = page.getByRole("button", { name: "子会话 流式读取测试结果" });
  await expect(trigger).toBeVisible();
  await expect(branch).toBeHidden();
  await trigger.press("Enter");
  await branch.press("Escape");
  await expect(trigger).toBeFocused();
  await expect(branch).toBeHidden();
  await trigger.press("Enter");
  await branch.focus();
  await branch.press("Enter");
  const child = page.locator(".transcript");
  await expect(child.getByText("子会话输入", { exact: true })).toBeVisible();
  const back = page.getByRole("button", { name: "返回主会话" });
  await expect(back).toBeFocused();
  await expect(child.getByText("运行 npm test 验证旧格式", { exact: true })).toBeVisible();
  await expect(child.getByText(new RegExp(`^${titles.streaming}`))).toHaveCount(0);
  await expect(page.getByRole("radio", { name: "只看我说的" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "接着做", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "在对话中查找" }).click();
  const input = page.getByRole("searchbox", { name: "在对话中查找" });
  await input.fill("超过 50MB");
  await expect(page.getByText("无匹配消息")).toBeVisible();
  await input.fill("待确认");
  await expect(page.getByText("1 / 1 处")).toBeVisible();
  await back.focus();
  await back.press("Enter");
  await expect(trigger).toBeFocused();
  await expect(branch).toBeHidden();
  await expect(page.getByRole("radio", { name: "只看我说的" })).toBeVisible();
  await expect(page.locator(".transcript").getByText(new RegExp(`^${titles.streaming}`))).toBeVisible();
});

test("can follow a relay to an archived conversation in another project", async ({ page }) => {
  await openConversation(page, titles.markdown);
  // The relayed conversation's file is refused once read: it is left with its archive.
  await setFaults({ unreadable: [files.relay] });
  await openConversation(page, titles.relay);
  await expect(page.getByText("仅保留归档", { exact: true })).toBeVisible();
  await expect(page.getByText("已归档对话", { exact: true })).toHaveCount(0);
  // Codex archives conversations; Claude Code keeps none apart, so the archived side is Codex's.
  await page.getByRole("button", { name: "接力自 Codex", exact: true }).click();
  await expect(page.locator(".conversation-agent")).toHaveText("Codex");
  await expect(page.getByText("原记录可读", { exact: true })).toBeVisible();
  await expect(page.getByText("已归档对话", { exact: true })).toBeVisible();
  await expect(page.locator(".transcript").getByText(/^给 Windows 安装包配上签名证书/)).toBeVisible();
  await expect(page.getByRole("button", { name: /^给 Windows 安装包配上签名证书/ })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "release", exact: true })).toBeVisible();
});

test("live find returns focus to the composer without sending its draft", async ({ page }) => {
  await openConversation(page, titles.streaming);
  await continueHere(page);
  const composer = page.getByRole("textbox", { name: "给 Agent 的消息" });
  await composer.fill("继续检查测试");
  await composer.press("ControlOrMeta+f");
  const find = page.getByRole("searchbox", { name: "在对话中查找" });
  await expect(find).toBeFocused();
  await find.fill("readFileSync");
  await find.press("Enter");
  await find.press("Escape");
  await expect(composer).toBeFocused();
  await expect(composer).toHaveValue("继续检查测试");
  await expect(page.getByText("已连接", { exact: true })).toBeVisible();
});

test("find scrolls to a unique result outside the mounted rows", async ({ page }) => {
  await openConversation(page, titles.long);
  await page.getByRole("radio", { name: "完整", exact: true }).click();
  const transcript = page.locator(".transcript");
  await expect(transcript.getByText("第 23 轮改好了。", { exact: true })).toBeInViewport();
  // Only the first reply says it; later turns repeat the first prompt, not this.
  const result = transcript.getByText(/^先写方案。/);
  await expect(result).toHaveCount(0);
  await page.getByRole("button", { name: "在对话中查找" }).click();
  const input = page.getByRole("searchbox", { name: "在对话中查找" });
  await input.fill("先写方案");
  await expect(page.getByText("1 / 1 处")).toBeVisible();
  await expect(result).toBeInViewport();
  await expect(input).toBeFocused();
  await transcript.evaluate((element) => {
    const view = element as unknown as { scrollHeight: number; scrollTop: number };
    view.scrollTop = view.scrollHeight;
  });
  await expect(result).toHaveCount(0);
  await input.press("Enter");
  await expect(result).toBeInViewport();
});

test("many children use a scrollable disclosure over the transcript", async ({ page }) => {
  await page.setViewportSize({ width: 530, height: 800 });
  await openConversation(page, titles.delegated);
  const transcript = page.locator(".transcript");
  await expect(transcript).toBeVisible();
  const height = (await transcript.boundingBox())!.height;
  const list = page.locator(".conversation-branches");
  const trigger = list.getByText("子会话 · 28", { exact: true });
  const find = page.getByRole("button", { name: "在对话中查找" });
  const triggerBox = (await trigger.boundingBox())!;
  const findBox = (await find.boundingBox())!;
  expect(triggerBox.y).toBeCloseTo(findBox.y);
  expect(triggerBox.y + triggerBox.height).toBeLessThanOrEqual((await transcript.boundingBox())!.y);
  await trigger.click();
  await expect(list.getByRole("button", { name: "子会话 流式读取测试结果 28" })).toHaveCount(1);
  expect((await transcript.boundingBox())!.height).toBeCloseTo(height);
  await list.getByRole("button", { name: "子会话 流式读取测试结果 28" }).click();
  await expect(page.getByText("子会话输入", { exact: true })).toBeVisible();
  await expect(page.locator('[aria-current="location"]')).toHaveText("子会话 流式读取测试结果 28");
  await page.getByRole("button", { name: "返回主会话" }).press("Enter");
  await expect(list.locator("summary")).toBeFocused();
});

test("hovering, focusing and copying a message keeps the reading position", async ({ page }) => {
  await openConversation(page, titles.long);
  await page.getByRole("radio", { name: "完整", exact: true }).click();
  const transcript = page.locator(".transcript");
  const message = transcript.locator(".message").filter({ hasText: "第 23 轮改好了。" }).last();
  const copy = message.getByRole("button", { name: "复制（脱敏）" });
  await expect(message).toBeInViewport();
  await page.mouse.move(0, 0);
  const position = async () => ({
    message: await message.boundingBox(),
    scroll: await transcript.evaluate((element) => (element as unknown as { scrollTop: number }).scrollTop),
  });
  const initial = await position();
  await expect(message.locator(".message-copy")).toHaveCSS("opacity", "0");
  await message.hover();
  await expect(message.locator(".message-copy")).toHaveCSS("opacity", "1");
  expect(await position()).toEqual(initial);
  await page.mouse.move(0, 0);
  await focusWithKeyboard(copy);
  await expect(message.getByRole("tooltip", { name: "复制（脱敏）" })).toBeVisible();
  expect(await position()).toEqual(initial);
  await copy.press("Enter");
  await expect(message.getByRole("status")).toHaveText("已复制");
  expect(await position()).toEqual(initial);
});

test.describe("a narrow English conversation", () => {
  test.use({ locale: "en-US" });

  test("keeps the archive status and Find inside its pane", async ({ page }) => {
    await page.setViewportSize({ width: 530, height: 700 });
    await page.goto("/");
    await page.getByRole("button", { name: "All projects", exact: true }).click();
    await page.getByRole("button", { name: new RegExp(`^${titles.relay}`) }).click();
    await page.getByRole("button", { name: "Continued from Codex", exact: true }).click();
    const pane = page.getByRole("region", { name: "Conversation", exact: true });
    await expect(pane.getByText("Original record available", { exact: true })).toBeInViewport();
    await expect(pane.getByText("Archived conversation", { exact: true })).toBeInViewport();
    const find = pane.getByRole("button", { name: "Find in conversation" });
    await expect(find).toBeInViewport();
    const boundary = (await pane.boundingBox())!;
    const control = (await find.boundingBox())!;
    expect(control.x + control.width).toBeLessThanOrEqual(boundary.x + boundary.width);
    await find.click();
    await expect(pane.getByRole("searchbox", { name: "Find in conversation" })).toBeFocused();
  });
});

test("held Escape cannot close the pane after the dismissed date scrolls away", async ({ page }) => {
  await openConversation(page, titles.long);
  await page.getByRole("radio", { name: "完整", exact: true }).click();
  const transcript = page.locator(".transcript");
  const message = transcript.locator(".message").filter({ hasText: "第 23 轮改好了。" }).last();
  await message.locator(".message-time").hover();
  await expect(page.getByRole("tooltip")).toHaveCount(1);
  await page.keyboard.down("Escape");
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await transcript.hover();
  await page.mouse.wheel(0, -100000);
  await expect(message).toHaveCount(0);
  await page.keyboard.down("Escape");
  await expect(transcript).toBeVisible();
  await page.keyboard.up("Escape");
  await page.keyboard.press("Escape");
  await expect(transcript).toHaveCount(0);
});
