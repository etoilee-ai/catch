// The file a reference names, previewed as catch-chat reads it on the real engine: a file larger
// than the preview reads, an empty one, a line past what was read and mixed line endings.
import type { Page } from "@playwright/test";
import { guardPierreRuntime } from "../support/pierreSafety";
import { openConversation, titles } from "./conversation";
import { expect, test } from "./test";

async function open(page: Page, title: string) {
  await openConversation(page, title);
  await page.getByRole("button", { name: /^预览文件：codex\.mjs:\d+$/u }).click();
  return page.getByRole("dialog", { name: "当前文件", exact: true });
}

/** The number of the last line a file viewer shows once scrolled to its end. */
const lastLine = async (viewer: ReturnType<Page["locator"]>) =>
  Number(await viewer.locator("[data-line]").last().getAttribute("data-line"));

for (const colorScheme of ["dark", "light"] as const) {
  test(`virtual file previews load lazily under packaged CSP in ${colorScheme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    const { requests, assertSafe } = await guardPierreRuntime(page);
    const response = await page.goto("/");
    expect(response!.headers()["content-security-policy"]).toContain("default-src 'self'");
    await openConversation(page, titles.large);
    expect(requests.some((url) => url.includes("/PierreFile-"))).toBe(false);
    const reference = page.getByRole("button", { name: /^预览文件：codex\.mjs:\d+$/u });
    await reference.click();
    const dialog = page.getByRole("dialog", { name: "当前文件", exact: true });
    const file = dialog.locator(".plain-file");
    const selected = file.locator('[data-line="40000"][data-selected-line]');
    await expect(selected).toBeInViewport();
    await expect(selected).toHaveText("方案");
    await dialog.getByRole("button", { name: "复制预览内容", exact: true }).click();
    await expect(dialog.getByText("已复制预览内容", { exact: true })).toBeVisible();
    await expect(file.locator('[data-column-number="40000"]')).toHaveText("40000");
    expect(await file.locator("[data-line]").count()).toBeLessThan(300);
    await expect(dialog.getByText("文件较大，本次仅显示开头部分。", { exact: true })).toBeVisible();
    expect(requests.some((url) => url.includes("/PierreFile-"))).toBe(true);
    await expect(file.locator("[data-diffs-header]")).toHaveCount(0);
    for (const scheme of [colorScheme, colorScheme === "dark" ? "light" : "dark"] as const) {
      await page.evaluate(
        (value) => (globalThis as unknown as Window).catchTheme.setPreference(value),
        scheme,
      );
      const colors = await page.evaluate<{ text: string; selected: string }>(`(() => {
        const el = document.createElement('span'); document.body.append(el);
        el.style.color = 'var(--color-text)'; const text = getComputedStyle(el).color;
        el.style.color = 'var(--color-selected)'; const selected = getComputedStyle(el).color;
        el.remove(); return {text, selected};
      })()`);
      await expect(selected).toHaveCSS("color", colors.text);
      await expect(selected).toHaveCSS("background-color", colors.selected);
      await expect(selected).toHaveCSS("font-size", "12px");
    }
    const viewport = dialog.locator(".plain-file-scroll");
    await viewport.evaluate((el) => {
      const scroll = el as unknown as { scrollTop: number; scrollHeight: number };
      scroll.scrollTop = scroll.scrollHeight;
    });
    // The file is longer than the preview reads; its last line read is the last shown.
    await expect.poll(() => lastLine(file)).toBeGreaterThan(70_000);
    await expect(file.locator("[data-line]").last()).toBeInViewport();
    // Rendering subsequent windows must not pull the reader back to the reference.
    await expect(selected).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(reference).toBeFocused();
    await reference.click();
    await expect(selected).toBeInViewport();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "资料", exact: true }).click();
    // The engine lists no plain-text artifacts; a web page's source is the one an artifact's file
    // viewer shows.
    await page.getByRole("button", { name: "plan.html", exact: true }).locator(".artifact-path").click();
    const artifact = page.getByRole("region", { name: "资料预览", exact: true });
    await artifact.getByRole("radio", { name: "源码" }).click();
    await expect(artifact.locator('[data-line="1"]')).toHaveText("方案");
    await expect(artifact.locator("[data-selected-line]")).toHaveCount(0);
    // A virtual window need not retain the last source line while its first line is visible.
    await artifact.locator(".plain-file-scroll").evaluate((element) => {
      const scroll = element as unknown as { scrollTop: number; scrollHeight: number };
      scroll.scrollTop = scroll.scrollHeight;
    });
    await expect(artifact.locator('[data-line="400"]')).toHaveText("方案");
    await expect(artifact.locator('[data-line="400"]')).toBeInViewport();
    await expect(artifact.locator(".preview-note-action")).toBeInViewport({ ratio: 1 });
    await artifact.getByRole("button", { name: "复制预览内容", exact: true }).click();
    await expect(artifact.getByText("已复制预览内容", { exact: true })).toBeVisible();
    await assertSafe();
  });
}

// catch-chat previews a file from its first line, so a preview never starts at an offset.
test("keeps empty lines and out-of-preview notices", async ({ page }) => {
  let dialog = await open(page, titles.empty);
  await expect(dialog.locator('[data-line="1"][data-selected-line]')).toBeInViewport();
  await expect(dialog.locator("[data-column-number]")).toHaveText("1");
  await page.keyboard.press("Escape");
  dialog = await open(page, titles.outside);
  await expect(dialog.getByRole("status")).toHaveText("引用位置超出了本次预览范围。");
  await expect(dialog.locator('[data-line="1"]')).toBeInViewport();
  await expect(dialog.locator("[data-selected-line]")).toHaveCount(0);
});

test("renders mixed line endings and literal markup without splitting Unicode or loading resources", async ({
  page,
}) => {
  const requests: string[] = [];
  page.on("request", (request) => requests.push(request.url()));
  const dialog = await open(page, titles.mixed);
  await expect(dialog.locator("[data-line]")).toHaveCount(4);
  await expect(dialog.locator('[data-line="1"]')).toHaveText("汉👩‍💻é🙂");
  await expect(dialog.locator('[data-line="2"]')).toHaveText('<img src="https://invalid.example/file">');
  await expect(dialog.locator('[data-line="4"][data-selected-line]')).toBeInViewport();
  await expect(dialog.locator('[data-line="4"]')).toHaveText("");
  await expect(dialog.locator("img")).toHaveCount(0);
  expect(requests.filter((url) => url.includes("invalid.example"))).toEqual([]);
});
