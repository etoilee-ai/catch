import { focusWithKeyboard } from "../keyboard-focus";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { codexSessions, openStreamingConversation, streamingAgent } from "./sample";
import { call, expect, startOver, test } from "./test";

test("groups consecutive main-agent replies while preserving text, times and disk Markdown", async ({
  page,
}) => {
  await startOver({ start: "markdown-library" });
  const [, relative] = (await call("libraryConversation", {
    agent: streamingAgent,
    sessionId: codexSessions.streaming,
  })) as [string, string];
  const original = await call("libraryBody", { relative });
  await page.goto("/");
  await openStreamingConversation(page);
  await page.getByRole("button", { name: "阅读会话库" }).click();
  const prose = page.locator(".library-prose");
  await expect(prose.locator(".library-author")).toHaveCount(4);
  await expect(prose.locator(".library-message")).toHaveCount(5);
  await expect(page.locator(".library-reader > header .library-filebar")).toBeVisible();
  await expect(prose.locator(".library-intro h1")).toHaveCount(0);
  const outline = page.getByRole("button", { name: "切换会话目录" });
  await expect(outline).toHaveAttribute("aria-expanded", "false");
  await outline.click();
  await expect(page.getByRole("navigation", { name: "会话目录" }).getByRole("button")).toHaveCount(2);
  await outline.click();
  await page.getByRole("radio", { name: "只看我说的" }).click();
  await expect(prose.locator(".library-author")).toHaveCount(2);
  await page.getByRole("radio", { name: "精简", exact: true }).click();
  const group = prose.locator('.library-message-group[data-role="assistant"]').last();
  await expect(group.locator(".library-author")).toHaveCount(1);
  await expect(group.locator(".library-message")).toHaveCount(2);
  await expect(group).toContainText("41 个测试通过，2 个和旧格式有关的用例待确认");
  await expect(group).toContainText("正在把 readFileSync 换成逐行读取的 stream");
  await expect(group.locator(".library-author .tooltip-anchor > span")).toHaveText("16:19–16:20");
  expect(original).toContain(" interim -->");
  expect(original).toContain(" final -->");
  const work = group.locator("summary");
  const progress = group.locator(".library-progress");
  const result = group.locator(".library-message").last();
  await expect(work).toHaveText("工作过程 · 1 条进展");
  await expect(progress).toBeHidden();
  await expect(result).toBeVisible();
  await result.hover();
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await expect(result.locator("[tabindex]")).toHaveCount(0);
  await focusWithKeyboard(work);
  await work.press("Enter");
  await expect(progress).toBeVisible();
  await expect(progress.locator("time")).toHaveText("16:19");
  await progress.hover();
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await work.press("Space");
  await expect(progress).toBeHidden();
  const menu = page.getByRole("button", { name: "文件操作", exact: true });
  await menu.click();
  await page.getByRole("menuitem", { name: "展开全部工作过程" }).click();
  await expect(progress).toBeVisible();
  await menu.click();
  await page.getByRole("menuitem", { name: "收起全部工作过程" }).click();
  await expect(progress).toBeHidden();
  await page.setViewportSize({ width: 389, height: 800 });
  await menu.click();
  const option = (name: string) => page.getByRole("menuitemcheckbox", { name });
  await option("完整阅读").click();
  await expect(work).toHaveCount(0);
  await expect(group.locator(".library-message").first()).toBeVisible();
  await option("显示每条消息时间").click();
  await expect(group.locator(".library-clock")).toHaveText(["16:19:00", "16:20:00"]);
  await option("只看我说的").click();
  await expect(prose.locator(".library-author")).toHaveCount(2);
  await expect(group).toHaveCount(0);
  await option("精简阅读").click();
  await option("显示每条消息时间").click();
  await page.keyboard.press("Escape");
  await expect(work).toBeVisible();
  await expect(progress).toBeHidden();
  await page.setViewportSize({ width: 600, height: 800 });
  const modes = page.getByRole("combobox", { name: "阅读模式" });
  await modes.selectOption("user");
  await expect(group).toHaveCount(0);
  await modes.selectOption("compact");
  await work.click();
  await expect(progress).toBeVisible();
  await expect(result).toBeVisible();
  await expect(prose.locator(".library-author")).toHaveCount(4);
  expect(await call("libraryBody", { relative })).toBe(original);
  await page.getByRole("button", { name: "← 返回全部项目" }).click();
  await expect(page.getByRole("button", { name: "阅读会话库" })).toBeFocused();
});

test("offers one mode picker per width and keeps find on the toolbar", async ({ page }) => {
  await startOver({ start: "markdown-library" });
  await page.goto("/");
  await openStreamingConversation(page);
  await page.getByRole("button", { name: "阅读会话库" }).click();
  const modes = page.getByRole("radiogroup", { name: "阅读模式" });
  const select = page.getByRole("combobox", { name: "阅读模式" });
  const trigger = page.getByRole("button", { name: "文件操作", exact: true });
  const menu = page.getByRole("menu", { name: "文件操作" });
  const find = page.getByRole("button", { name: "在正文中查找", exact: true });
  await modes.getByRole("radio", { name: "完整" }).click();
  for (const width of [651, 650, 390, 389, 390, 651]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(find).toBeInViewport();
    await expect(modes).toHaveCount(width > 650 ? 1 : 0);
    await expect(select).toHaveCount(width >= 390 && width <= 650 ? 1 : 0);
    if (width > 650) await expect(modes.getByRole("radio", { name: "完整" })).toBeChecked();
    else if (width >= 390) await expect(select).toHaveValue("full");
    await trigger.click();
    await expect(menu.getByRole("menuitem")).toHaveText(["在文件夹中显示", "用默认应用打开"]);
    const checks = menu.getByRole("menuitemcheckbox");
    await expect(checks).toHaveText(
      width < 390 ? ["精简阅读", "完整阅读", "只看我说的", "显示每条消息时间"] : ["显示每条消息时间"],
    );
    if (width < 390) await expect(menu.getByRole("menuitemcheckbox", { name: "完整阅读" })).toBeChecked();
    await expect(menu.getByRole("separator")).toHaveCount(width < 390 ? 2 : 1);
    await page.keyboard.press("Escape");
    await expect(trigger).toBeFocused();
  }
});

async function openLongReplies(page: Page) {
  await startOver({ start: "markdown-library" });
  const [, relative] = (await call("libraryConversation", {
    agent: streamingAgent,
    sessionId: codexSessions.streaming,
  })) as [string, string];
  const root = (await call("markdownLibrary")) as string;
  await call("setMarkdownGeneration", { enabled: false });
  const paragraphs = Array.from({ length: 30 }, (_, index) => `Recorded paragraph ${index}.`).join("\n\n");
  const middle = `## Earlier evidence\n\n${paragraphs}\n\n## Midway evidence\n\n${paragraphs}\n\n## Later evidence\n\n${paragraphs}`;
  const message = (minute: string, text: string) =>
    `<!-- catch:message assistant 2026-11-17T08:${minute}:00Z ${text.length} ${minute === "20" ? "final" : "interim"} -->\n\n## Assistant\n\n${text}\n\n`;
  await writeFile(
    join(root, relative),
    "<!-- catch:conversation:2 -->\n\n# Recorded notes\n\n" +
      message("18", "First reply. First repeated.\n\n- Parent **target**\n  - Child text") +
      message("19", middle) +
      message("20", "Last reply.[^1]\n\n[^1]: Source note."),
  );
  await page.goto("/");
  await openStreamingConversation(page);
  await page.getByRole("button", { name: "阅读会话库" }).click();
}

test("preserves the footnote description when building the outline", async ({ page }) => {
  await openLongReplies(page);
  await expect(page.getByRole("button", { name: "Midway evidence" })).toBeVisible();
  const prose = page.locator(".library-prose");
  const ref = prose.locator("a[data-footnote-ref]");
  await expect(ref).toHaveCount(1);
  const id = await ref.getAttribute("aria-describedby");
  expect(id).toBeTruthy();
  await expect(prose.locator('h2[id="' + id + '"]')).toHaveCount(1);
});

test("reveals a collapsed heading and stays quiet during selection and scrolling", async ({ page }) => {
  await openLongReplies(page);
  const prose = page.locator(".library-prose");
  const detail = prose.locator(".library-progress");
  await expect(prose.locator("summary")).toHaveText("工作过程 · 2 条进展");
  await expect(detail).toBeHidden();
  await page.getByRole("button", { name: "Midway evidence" }).click();
  await expect(detail.getByRole("heading", { name: "Midway evidence" })).toBeInViewport();
  const box = (await prose.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + 150);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 65, box.y + 225, { steps: 8 });
  await page.mouse.up();
  expect(
    await page.evaluate(
      () => String((globalThis as unknown as { getSelection(): unknown }).getSelection()).length,
    ),
  ).toBeGreaterThan(0);
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await page.mouse.wheel(0, 260);
  await expect(detail.getByRole("heading", { name: "Midway evidence" })).not.toBeInViewport();
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await page.setViewportSize({ width: 470, height: 540 });
  await expect(detail).toBeVisible();
  await expect(page.getByRole("tooltip")).toHaveCount(0);
});

test("find in document reveals a folded paragraph and moves between matches", async ({ page }) => {
  await openLongReplies(page);
  const progress = page.locator(".library-progress");
  await expect(progress).toBeHidden();
  const find = page.getByRole("button", { name: "在正文中查找", exact: true });
  await find.click();
  const input = page.getByRole("searchbox", { name: "在正文中查找" });
  await input.fill("First");
  await expect(page.getByRole("status").filter({ hasText: "1 / 2" })).toBeVisible();
  await input.press("Enter");
  await expect(page.getByRole("status").filter({ hasText: "2 / 2" })).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() =>
        (globalThis as unknown as { CSS: { highlights: Map<string, Set<unknown>> } }).CSS.highlights
          .get("library-current")
          ?.values()
          .next()
          .value?.toString(),
      ),
    )
    .toBe("First");
  await input.fill("Parent target");
  await expect(progress.locator("li[data-reading-match]")).toBeInViewport();
  await input.fill("Child text");
  await expect(progress.locator("li[data-reading-match]")).toHaveText("Child text");
  await expect(page.getByRole("status").filter({ hasText: "1 / 1" })).toBeVisible();
  await input.fill("Recorded paragraph");
  const list = page.getByRole("navigation", { name: "正文匹配项" });
  await list.getByRole("button", { name: "下一页" }).click();
  await expect(page.getByRole("status").filter({ hasText: "51 / 90" })).toBeVisible();
  await expect(list.locator('[aria-current="location"]')).toContainText("Recorded paragraph 20.");
  await input.press("Shift+Enter");
  await expect(page.getByRole("status").filter({ hasText: "50 / 90" })).toBeVisible();
  await expect(list.locator('[aria-current="location"]')).toBeInViewport();
  await input.fill("Recorded paragraph 26.");
  await expect(progress).toBeVisible();
  const match = progress.locator("[data-reading-match]");
  await expect(match).toBeInViewport();
  await expect(page.getByRole("status").filter({ hasText: "1 / 3" })).toBeVisible();
  await input.press("Enter");
  await expect(page.getByRole("status").filter({ hasText: "2 / 3" })).toBeVisible();
  await expect(match).toBeInViewport();
  await input.press("Escape");
  await expect(input).toHaveCount(0);
  await expect(match).toHaveCount(0);
  await expect(find).toBeFocused();
});

test("returns to the open progress at the previous reading position after switching files", async ({
  page,
}) => {
  await openLongReplies(page);
  await page.getByRole("button", { name: "Midway evidence" }).click();
  const heading = page.getByRole("heading", { name: "Midway evidence" });
  await expect(heading).toBeInViewport();
  const files = page.locator(".library-leaf");
  const first = files.filter({ hasText: "把 Codex 适配器改成流式读取" });
  await files.filter({ hasText: "资料列表按天分组" }).click();
  await expect(heading).toHaveCount(0);
  await first.click();
  await expect(heading).toBeInViewport();
});

test("resumes the previous turn after reload and width change without storing message content", async ({
  page,
}, info) => {
  await startOver({ start: "markdown-library" });
  const [, relative] = (await call("libraryConversation", {
    agent: streamingAgent,
    sessionId: codexSessions.streaming,
  })) as [string, string];
  const root = (await call("markdownLibrary")) as string;
  await call("setMarkdownGeneration", { enabled: false });
  const prompts = [
    "先写个流式读取方案",
    "兼容旧格式并补充测试",
    "对比大文件内存占用",
    "中间有一行损坏怎么办？",
    "检查最后一行没有换行符的情况",
    "整理变更说明和验证结果",
  ];
  const answers = [
    "计划按行读取记录，每次只解析一个事件，避免一次把整个会话文件加载到内存。",
    "旧版解析流程保持不变，补充新旧格式的对照测试。",
    "用同一份大文件分别验证两种读取方式，记录读取时间和内存峰值。",
    "遇到损坏的行会记录行号，然后继续读取。前后两条有效消息都能正常显示。",
    "已经覆盖末行无换行符和文件末尾有空行两种情况。两次读取的最后一条消息都保留了。",
    "新版逐行读取会话，保留旧格式解析逻辑。补充了损坏行、空行和末行无换行符的回归测试。\n\n- 大文件分行处理，保留原始顺序。\n- 单行错误不影响后续记录。\n- 文件末尾无需额外换行。",
  ];
  const emit = (role: string, text: string, i: number) =>
    "<!-- catch:message " +
    role +
    " 2026-11-17T08:" +
    i +
    ":00Z " +
    text.length +
    " -->\n\n## " +
    (role === "user" ? "User" : "Assistant") +
    "\n\n" +
    text +
    "\n\n";
  const body =
    "<!-- catch:conversation:2 -->\n\n# 先写个流式读取方案\n\ncatch-playground · codex\n\n" +
    prompts
      .map(
        (prompt, i) =>
          emit("user", prompt, 10 + i * 7) +
          emit("assistant", answers[i]! + (i < 3 ? "\n\n" + answers[0]!.repeat(5) : ""), 14 + i * 7),
      )
      .join("");
  await writeFile(join(root, relative), body);
  const open = async () => {
    await openStreamingConversation(page);
    await page.getByRole("button", { name: "阅读会话库" }).click();
  };
  await page.goto("/");
  await open();
  const index = page.getByRole("navigation", { name: "会话目录" });
  const item = index.getByRole("button").nth(3);
  await expect(index.getByRole("button")).toHaveCount(6);
  await page.setViewportSize({ width: 1150, height: 520 });
  await item.click();
  const turn = page.locator(".library-prose").getByText(prompts[3]!, { exact: true });
  await expect(turn).toBeInViewport();
  await expect(item).toHaveAttribute("aria-current", "location");
  await page.reload();
  await page.setViewportSize({ width: 1280, height: 620 });
  await page.emulateMedia({ colorScheme: "light" });
  await open();
  await expect(turn).toBeInViewport();
  await expect(page.getByText(/11 月 17 日.*上次读到第 4 轮/u)).toBeVisible();
  const saved = await page.evaluate(() =>
    (globalThis as unknown as { localStorage: { getItem(k: string): string | null } }).localStorage.getItem(
      "catch.library.bookmarks.v1",
    ),
  );
  expect(saved).toBeTruthy();
  expect(saved).not.toContain(prompts[3]);
  expect(saved).not.toContain(relative);
  await expect(item).toHaveAttribute("aria-current", "location");
  await page.screenshot({ path: info.outputPath("reader-resume.png") });
  await page.getByRole("button", { name: "专注阅读", exact: true }).click();
  await expect(page.getByText("第 4 / 6 轮")).toBeVisible();
  await expect(turn).toBeInViewport();
  await page.screenshot({ path: info.outputPath("reader-focus.png") });
  await page.keyboard.press("Escape");
  await expect(turn).toBeInViewport();
  await expect(item).toHaveAttribute("aria-current", "location");
  await page.getByRole("button", { name: "在正文中查找", exact: true }).click();
  const query = page.getByRole("searchbox", { name: "在正文中查找" });
  await query.fill(prompts[0]!);
  await expect(turn).not.toBeInViewport();
  await page.getByRole("button", { name: "回到查找前" }).click();
  await expect(turn).toBeInViewport();
  await expect(item).toHaveAttribute("aria-current", "location");
  await expect(page.getByText(/11 月 17 日.*上次读到第 4 轮/u)).toBeVisible();
  await page.getByRole("button", { name: "回到开头" }).click();
  await expect(page.locator(".library-prose").getByText(prompts[0]!, { exact: true })).toBeInViewport();
  await page.setViewportSize({ width: 400, height: 630 });
  await expect(index).toBeHidden();
  await page.getByRole("button", { name: "切换会话目录" }).click();
  await item.click();
  await expect(index).toBeHidden();
  await expect(turn).toBeInViewport();
  expect(await call("libraryBody", { relative })).toBe(body);
});

test("returns from toolbar find to the original position and open logs at wide and narrow widths", async ({
  page,
}) => {
  await openLongReplies(page);
  const pane = page.locator(".library-prose");
  const log = pane.locator("details");
  const input = page.getByRole("searchbox", { name: "在正文中查找" });
  const top = () => pane.evaluate((el) => (el as unknown as { scrollTop: number }).scrollTop);
  for (const width of [1280, 400, 389]) {
    await page.setViewportSize({ width, height: 530 });
    const open = page.getByRole("button", { name: "在正文中查找", exact: true });
    await open.click();
    await expect(page.locator(".library-reader header").getByRole("searchbox")).toBeVisible();
    await input.fill("Later evidence");
    await expect(log).toHaveAttribute("open", "");
    await expect.poll(top).toBeGreaterThan(500);
    await input.press("ControlOrMeta+f");
    await input.fill("Midway evidence");
    await page.getByRole("button", { name: "回到查找前" }).click();
    await expect(input).toHaveCount(0);
    await expect(open).toBeFocused();
    await expect(log).not.toHaveAttribute("open", "");
    await expect.poll(top).toBe(0);
  }
});
