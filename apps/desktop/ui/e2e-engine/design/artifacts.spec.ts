import { previewSamples } from "./sample";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { control, expect, homeDir, test } from "./test";

test("find an artifact, see what was said when it changed, and go back to its conversation", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("navigation", { name: "页面" }).getByRole("button", { name: "资料" }).click();
  await expect(page.getByRole("heading", { name: "资料" })).toBeVisible();

  // The file path sits below the title and the prompt card only appears on the title.
  const title = page.getByRole("button", { name: previewSamples.streamingPlanTitle });
  const row = page.getByRole("listitem").filter({ has: title });
  const path = row.locator(".artifact-path");
  const heading = row.locator(".artifact-title");
  const titleBox = (await heading.boundingBox())!;
  const pathBox = (await path.boundingBox())!;
  expect(pathBox.x).toBeCloseTo(titleBox.x, 0);
  expect(pathBox.y).toBeGreaterThanOrEqual(titleBox.y + titleBox.height);

  const said = page.getByRole("tooltip").filter({ hasText: "最后一次改它时，你说的" });
  await expect(path).toHaveAttribute("title", /\/docs\/adapter-streaming\.md$/);
  await path.hover();
  await expect(said).toBeHidden();
  await heading.hover();
  await expect(said).toBeVisible();

  const pageRow = page
    .getByRole("listitem")
    .filter({ has: page.getByRole("button", { name: previewSamples.designTitle }) });
  await pageRow.locator(".artifact-title").hover();
  const quote = said.locator(".artifact-said .markdown-content");
  await expect(quote).toHaveCSS("-webkit-line-clamp", "4");
  const clipped = await quote.evaluate((node) => {
    const { scrollHeight, clientHeight } = node as { scrollHeight: number; clientHeight: number };
    return scrollHeight > clientHeight;
  });
  expect(clipped).toBe(true);
  await pageRow.getByRole("button", { name: "引用了 13 个文件" }).click();
  await expect(
    pageRow.getByText(/\/Downloads\/示例\/client\/catch-playground\/design\/ui-demo\/notes\.md$/),
  ).toBeVisible();

  // The idempotence note research wrote, among the earlier ones.
  const conversation = page
    .getByRole("region", { name: "更早" })
    .getByRole("listitem")
    .filter({ has: page.getByRole("button", { name: previewSamples.idempotentNoteTitle, exact: true }) })
    .getByRole("button", { name: "打开关联会话" });
  await conversation.hover();
  await expect(page.getByRole("tooltip", { name: "打开关联会话" })).toBeVisible();
  await conversation.click();
  // It opens beside the list of its project, research.
  await expect(page.getByRole("heading", { name: previewSamples.researchProject })).toHaveAttribute(
    "title",
    /\/notes\/research$/,
  );
  await expect(page.getByRole("region", { name: "对话" })).toBeVisible();
  await expect(page.getByRole("button", { name: "接着做", exact: true })).toBeVisible();
});

test("previews and switches artifacts without leaving the filtered list", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("navigation", { name: "页面" }).getByRole("button", { name: "资料" }).click();
  const search = page.getByRole("searchbox", { name: "搜索资料" });
  await search.fill(".md");
  const first = page.getByRole("button", { name: previewSamples.streamingPlanTitle, exact: true });
  await page.getByRole("listitem").filter({ has: first }).locator(".artifact-path").click();
  const preview = page.getByRole("region", { name: "资料预览" });
  await expect(preview.getByRole("heading", { name: "问题", exact: true })).toBeVisible();
  await expect(first).toHaveAttribute("aria-current", "true");
  await first.locator(".artifact-path").click();
  await search.hover();
  await expect(page.getByRole("tooltip").filter({ hasText: "最后一次改它时，你说的" })).toBeHidden();
  const second = page.getByRole("button", { name: previewSamples.idempotentNoteTitle, exact: true });
  await page.getByRole("listitem").filter({ has: second }).locator(".file-badge").click();
  await expect(
    preview.getByRole("heading", { name: previewSamples.idempotentNoteTitle }).first(),
  ).toBeVisible();
  await expect(second).toHaveAttribute("aria-current", "true");
  await page.keyboard.press("Escape");
  await expect(preview).toBeHidden();
  await expect(first).toBeFocused();
  await expect(search).toHaveValue(".md");

  await first.click();
  const projects = page.getByRole("button", { name: "所有项目" });
  await projects.click();
  await expect(page.getByRole("searchbox", { name: "找项目" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toBeHidden();
  await expect(projects).toBeFocused();
  await expect(preview).toBeVisible();
  await search.focus();
  await page.keyboard.press("Escape");
  await expect(preview).toBeHidden();
  await expect(search).toHaveValue(".md");
});

test("a narrow preview returns to the same place in the list", async ({ page }) => {
  await page.setViewportSize({ width: 760, height: 560 });
  await page.goto("/");
  await page.getByRole("navigation", { name: "页面" }).getByRole("button", { name: "资料" }).click();
  const title = page.getByRole("button", { name: previewSamples.idempotentNoteTitle, exact: true });
  await title.scrollIntoViewIfNeeded();
  const list = page.locator(".artifacts-results");
  const scrollTop = await list.evaluate((node) => (node as { scrollTop: number }).scrollTop);
  expect(scrollTop).toBeGreaterThan(0);
  await title.focus();
  await page.keyboard.press("Enter");
  const preview = page.getByRole("region", { name: "资料预览" });
  await expect(preview.getByRole("button", { name: "用默认应用打开" }).first()).toBeInViewport();
  await expect(title).toBeHidden();
  await expect(page.getByRole("searchbox", { name: "搜索资料" })).toBeHidden();
  await preview.getByRole("button", { name: "关闭预览" }).click();
  await expect(title).toBeFocused();
  await expect(page.getByRole("searchbox", { name: "搜索资料" })).toBeVisible();
  expect(await list.evaluate((node) => (node as { scrollTop: number }).scrollTop)).toBeCloseTo(scrollTop, 0);
});

test("Escape closes a web preview after clicking its page", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("navigation", { name: "页面" }).getByRole("button", { name: "资料" }).click();
  const title = page.getByRole("button", { name: previewSamples.designTitle, exact: true });
  await title.click();
  const preview = page.getByRole("region", { name: "资料预览" });
  const frame = preview.locator("iframe");
  await expect(frame).toHaveAttribute("sandbox", "");
  await frame.contentFrame().getByRole("heading", { name: "资料" }).click();
  await expect(frame).not.toBeFocused();
  await page.keyboard.press("Escape");
  await expect(preview).toBeHidden();
  await expect(title).toBeFocused();
});

test("a web page's preview says what it left out and switches to its source", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("navigation", { name: "页面" }).getByRole("button", { name: "资料" }).click();
  const report = page.getByRole("button", { name: "Windows 打包问题排查" });
  const row = page.getByRole("listitem").filter({ has: report });
  await expect(row.locator(".artifact-path-project")).toBeHidden();
  await report.click();

  const preview = page.getByRole("region", { name: "资料预览" });
  const note = preview.getByRole("region", { name: "静态预览说明" });
  await expect(note).toContainText("文件已读取");
  await expect(note).toContainText("本地图片和媒体 4 个");
  await expect(note.getByText("style.css")).toBeVisible();
  const frame = preview.locator("iframe");
  await expect(frame).toHaveAttribute("sandbox", "");
  // The note sits above the page, where it is read before the broken pictures.
  expect((await note.boundingBox())!.y).toBeLessThan((await frame.boundingBox())!.y);
  // The project column is hidden beside the preview, so the row names it before the path.
  const project = row.locator(".artifact-path-project");
  await expect(project).toBeVisible();
  await expect(project).toHaveText("catch");

  await preview.getByRole("radio", { name: "源码" }).click();
  await expect(frame).toHaveCount(0);
  await expect(preview.getByText(/shots\/1-npm-ci\.png/u)).toBeVisible();
  await preview.getByRole("radio", { name: "网页" }).click();
  await expect(preview.locator("iframe")).toBeVisible();
  await expect(report).toHaveAttribute("aria-current", "true");
});

test("searches inside artifacts in place, with filters and the same location as global search", async ({
  page,
}) => {
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "页面" })
    .getByRole("button", { name: "资料", exact: true })
    .click();
  const input = page.getByRole("searchbox", { name: "搜索资料" });
  await input.fill("目标用户");
  const row = page.locator(".artifact-open").filter({ hasText: "PRD.md" });
  const mark = row.locator("mark").first();
  await expect(mark).toHaveText("目标用户");
  await expect(mark).toBeInViewport({ ratio: 1 });
  await page.getByRole("button", { name: "所有类型" }).click();
  await page.getByRole("menuitemradio", { name: /^网页/ }).click();
  await expect(page.getByText("没有符合条件的资料")).toBeVisible();
  await page.getByRole("button", { name: "网页", exact: true }).click();
  await page.getByRole("menuitemradio", { name: /^文档/ }).click();
  await row.click();
  const pane = page.getByRole("region", { name: "资料预览" });
  await expect(pane.locator("[data-reading-match]")).toHaveText("2. 目标用户");
  await expect(mark).toBeInViewport({ ratio: 1 });
  await page.keyboard.press("Escape");
  await expect(row).toBeFocused();
  await expect(input).toHaveValue("目标用户");
  await input.fill("PRD.md");
  await expect(row.locator(".artifact-path mark")).toHaveText("PRD.md");
  await row.click();
  await expect(pane.getByRole("heading", { name: /目标用户/ })).toBeVisible();
  await expect(pane.locator("[data-reading-match]")).toHaveCount(0);
});

test("a held search never reports zero results and a failed search can retry in place", async ({ page }) => {
  await control({ method: "searchArtifacts", hold: true });
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "页面" })
    .getByRole("button", { name: "资料", exact: true })
    .click();
  const input = page.getByRole("searchbox", { name: "搜索资料" });
  await input.fill("不存在的搜索词");
  await input.fill("目标用户");
  await expect(page.getByRole("list", { name: "正在搜索资料" })).toBeVisible();
  await expect(page.getByText("没有符合条件的资料")).toHaveCount(0);
  await expect(page.getByText("0 份资料")).toHaveCount(0);
  await control({
    method: "searchArtifacts",
    error: { kind: "failed", message: "read failure", retryable: true },
  });
  await expect(page.getByText("无法搜索资料")).toBeVisible();
  await control({ method: "searchArtifacts" });
  await page.getByRole("button", { name: "重试" }).click();
  await expect(input).toHaveValue("目标用户");
  await expect(page.locator(".artifact-excerpt mark").first()).toHaveText("目标用户");
  await input.clear();
  await expect(page.getByRole("region", { name: "今天" })).toBeVisible();
});

test("selecting a different match in the open document locates it again", async ({ page }) => {
  const path = join(await homeDir(), "Downloads/示例/client/catch-playground/docs/PRD.md");
  const original = await readFile(path, "utf8");
  try {
    await page.goto("/");
    await page
      .getByRole("navigation", { name: "页面" })
      .getByRole("button", { name: "资料", exact: true })
      .click();
    const input = page.getByRole("searchbox", { name: "搜索资料" });
    const row = page.locator(".artifact-open").filter({ hasText: "PRD.md" });
    await input.fill("目标用户");
    await expect(row.locator("mark").first()).toHaveText("目标用户");
    await writeFile(path, "段落。\n\n".repeat(60) + original + "\n\n" + "附录。\n\n".repeat(50));
    await row.click();
    const pane = page.getByRole("region", { name: "资料预览" });
    const hit = pane.locator("[data-reading-match]");
    await expect(hit).toBeInViewport();
    await pane.getByRole("combobox").selectOption({ label: "回到开头" });
    await expect(hit).not.toBeInViewport();
    await input.fill("资料难找");
    await expect(row.locator("mark").first()).toHaveText("资料难找");
    await row.click();
    await expect(hit).toContainText("资料难找");
    await expect(hit).toBeInViewport();
  } finally {
    await writeFile(path, original);
  }
});
