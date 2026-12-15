import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, homeDir, test } from "./test";
import { previewSamples } from "./sample";

test("read a long preview, return from find and reopen at the same chapter", async ({ page }) => {
  const path = join(await homeDir(), "Downloads/示例/client/catch-playground/docs/adapter-streaming.md");
  const content = await readFile(path, "utf8");
  try {
    await writeFile(
      path,
      content + "\n\n" + "正文段落。\n\n".repeat(48) + "## 末章\n\n" + "附录。\n\n".repeat(30),
    );
    await page.goto("/");
    await page.getByRole("button", { name: "资料", exact: true }).click();
    const title = page.getByRole("button", { name: previewSamples.streamingPlanTitle, exact: true });
    await title.click();
    const pane = page.getByRole("region", { name: "资料预览" });
    await expect(
      pane.getByRole("heading", { name: previewSamples.streamingPlanTitle, exact: true }),
    ).toHaveCount(1);
    const details = pane.getByRole("button", { name: "文件详情" });
    await details.click();
    await expect(pane.getByText("docs/adapter-streaming.md", { exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(details).toBeFocused();
    await pane.getByRole("combobox", { name: "目录" }).selectOption({ label: "末章" });
    const chapter = pane.getByRole("heading", { name: "末章" });
    await expect(chapter).toBeInViewport();
    await pane.getByRole("button", { name: "在正文中查找" }).click();
    const field = pane.getByRole("searchbox");
    await field.fill("问题");
    await expect(pane.getByRole("heading", { name: "问题" })).toBeInViewport();
    await pane.getByRole("button", { name: "回到查找前" }).click();
    await expect(chapter).toBeInViewport();
    await pane.getByRole("button", { name: "关闭预览" }).click();
    await title.click();
    await expect(chapter).toBeInViewport();
    await pane
      .getByRole("heading", { name: previewSamples.streamingPlanTitle, exact: true })
      .press("ControlOrMeta+f");
    await expect(field).toBeFocused();
    await field.press("Escape");
    await expect(pane).toBeVisible();
    await expect(field).toBeHidden();
    const body = pane.locator(".preview-body");
    const fromEnd = () =>
      body.evaluate((node) => {
        const el = node as unknown as { scrollTop: number; clientHeight: number; scrollHeight: number };
        return Math.abs(el.scrollHeight - el.clientHeight - el.scrollTop);
      });
    await body.evaluate((node) => {
      const el = node as unknown as { scrollTop: number; scrollHeight: number };
      el.scrollTop = el.scrollHeight;
    });
    await expect.poll(fromEnd).toBeLessThan(2);
    await pane.getByRole("button", { name: "关闭预览" }).click();
    await title.click();
    await expect(pane.getByRole("combobox", { name: "目录" })).toBeVisible();
    await expect.poll(fromEnd).toBeLessThan(2);
    await pane.getByRole("combobox", { name: "目录" }).selectOption({ label: "回到开头" });
    await expect(pane.getByRole("heading", { name: "问题" })).toBeInViewport();
  } finally {
    await writeFile(path, content);
  }
});
