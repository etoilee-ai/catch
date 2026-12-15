// What a turn changed, as catch-chat reports the scripted agent's edits on the real engine: the
// review turn changes three files at once and a test run fails; the cases turn changes files in
// the shapes the diff renderer has to hold.
import type { Page } from "@playwright/test";
import { guardPierreRuntime } from "../support/pierreSafety";
import { continueHere, openConversation, titles } from "./conversation";
import { expect, test } from "./test";

async function turn(page: Page, prompt: string) {
  await openConversation(page, titles.references);
  await continueHere(page);
  await page.getByRole("textbox", { name: "给 Agent 的消息" }).fill(prompt);
  await page.getByRole("button", { name: "发送", exact: true }).click();
}

for (const colorScheme of ["dark", "light"] as const) {
  test(`highlighted diffs load on expansion under packaged CSP in ${colorScheme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    const { requests, assertSafe } = await guardPierreRuntime(page);
    const response = await page.goto("/");
    const csp = response!.headers()["content-security-policy"]!;
    expect(csp).toContain("default-src 'self'");
    expect(csp).not.toMatch(/wasm-unsafe-eval|worker-src[^;]*blob:/);
    await turn(page, "please review the change");
    await expect(page.getByText("Switched codex.mjs to streaming reads.")).toBeVisible();
    expect(requests.some((url) => url.includes("/PierreDiff-"))).toBe(false);

    const tools = page.locator("details.tool-run").filter({ hasText: "修改文件 1 次" }).last();
    await tools.locator(":scope > summary").click();
    const tool = tools.locator("details.message-tool").first();
    await tool.locator("summary").first().click();
    await tool.getByRole("button", { name: "展开完整输出" }).click();
    const diff = tool.locator(".file-diff");
    await expect(diff.locator("[data-line]")).toHaveCount(7);
    await expect(diff.locator("[data-line-type=change-addition][data-line]")).toHaveCount(3);
    await expect(diff.locator("[data-line-type=change-deletion][data-line]")).toHaveCount(2);
    await expect(diff.locator("[data-column-number]").first()).toContainText("1");
    await expect(diff.locator("[data-diffs-header]")).toHaveCount(0);
    await expect(diff.locator("[data-diff-span]").first()).toBeVisible();
    await expect(diff.locator("[data-line]").first()).toHaveCSS("font-size", "12px");
    expect(requests.some((url) => url.includes("/PierreDiff-"))).toBe(true);

    // The shadow tree must track the app's tokens even when the selected theme changes.
    for (const scheme of [colorScheme, colorScheme === "dark" ? "light" : "dark"] as const) {
      await page.evaluate(
        (value) => (globalThis as unknown as Window).catchTheme.setPreference(value),
        scheme,
      );
      await expect(page.locator("html")).toHaveAttribute("data-theme", scheme);
      const tokens = await page.evaluate<{
        text: string;
        keyword: string;
        number: string;
        font: string;
      }>(`(() => {
        const sample = document.createElement('span');
        sample.style.color = 'var(--color-text)';
        sample.style.fontFamily = 'var(--font-mono)';
        document.body.append(sample);
        const text = getComputedStyle(sample).color;
        sample.style.color = 'var(--color-syntax-keyword)';
        const keyword = getComputedStyle(sample).color;
        const font = getComputedStyle(sample).fontFamily;
        sample.style.color = 'var(--color-diff-added)';
        const number = getComputedStyle(sample).color;
        sample.remove();
        return { text, keyword, number, font };
      })()`);
      await expect(diff.locator("[data-line]").first()).toHaveCSS("color", tokens.text);
      await expect(diff.locator("[data-column-number][data-line-type=change-addition]").first()).toHaveCSS(
        "color",
        tokens.number,
      );
      await expect(diff.locator("pre")).toHaveCSS("font-family", tokens.font);
      await expect(diff).toHaveCSS("color-scheme", scheme);
      await expect(diff.locator('[data-line] span[style*="token-keyword"]').first()).toHaveCSS(
        "color",
        tokens.keyword,
      );
    }
    await tools.locator(":scope > summary").click();
    await page.getByText("查看本轮变更", { exact: true }).click();
    const changes = page.locator(".turn-changes");
    await expect(changes.locator(".file-diff [data-line]")).toHaveCount(7);
    await changes.getByText("created-empty.txt", { exact: true }).click();
    await expect(changes.getByText("没有可显示的文本差异。", { exact: true })).toBeVisible();
    await expect(changes.getByText("unchanged.txt", { exact: true })).toHaveCount(0);
    await changes.locator(".turn-file > summary").first().click();
    await expect(changes.locator(".file-diff")).toHaveCount(0);
    await changes.locator(".turn-file > summary").first().click();
    await expect(changes.locator(".file-diff [data-line]")).toHaveCount(7);
    await assertSafe();
  });
}

test("preserves fragment boundaries, additions, deletions, literal markup and long lines", async ({
  page,
}) => {
  const requests: string[] = [];
  page.on("request", (request) => requests.push(request.url()));
  await turn(page, "show the renderer cases");
  await page.getByText("查看本轮变更", { exact: true }).click();
  const changes = page.locator(".turn-changes");
  await expect(changes.getByText("本轮变更 · 8 个文件")).toBeVisible();
  const file = (name: string) =>
    changes.locator(".turn-file").filter({ has: page.locator("summary code", { hasText: name }) });
  await expect(file("large-context.txt").locator(".file-diff [data-line]")).toHaveCount(10);
  await expect(file("large-context.txt").locator("summary")).toContainText("+1 −1");
  await file("large-context.txt").locator("summary").click();
  await file("large-addition.txt").locator("summary").click();
  await expect(file("large-addition.txt").locator("summary")).toContainText("+2500 −0");
  await expect(file("large-addition.txt").getByText("差异较大或较复杂，显示修改前后的文本。")).toBeVisible();
  await expect(file("large-addition.txt").locator(".file-diff")).toHaveCount(0);
  await expect(file("large-addition.txt").locator("pre").last()).toContainText("line-2499");
  await file("large-addition.txt").locator("summary").click();
  await file("complex.txt").locator("summary").click();
  await expect(file("complex.txt").getByText("差异较大或较复杂，显示修改前后的文本。")).toBeVisible();
  await expect(file("complex.txt").locator("pre").first()).toContainText("before-2099");
  await expect(file("complex.txt").locator("pre").last()).toContainText("after-2099");
  await file("complex.txt").locator("summary").click();
  await file("新增.txt").locator("summary").click();
  await expect(changes.locator("[data-line]").filter({ hasText: "你好 🌿" })).toBeVisible();
  await expect(changes.getByText("记录末尾没有换行符")).toBeVisible();
  await file("deleted.txt").locator("summary").click();
  await expect(file("deleted.txt").locator("[data-line-type=change-deletion][data-line]")).toHaveText(
    "removed",
  );
  await file("fragments.txt").locator("summary").click();
  await expect(file("fragments.txt").locator(".file-diff")).toHaveCount(2);
  await expect(file("fragments.txt").locator("[data-line-type=change-addition][data-line]")).toHaveText([
    "first new",
    "second new",
  ]);
  await file("literal.html").locator("summary").click();
  await expect(file("literal.html").locator("[data-line-type=change-addition][data-line]")).toContainText(
    '<img src="https://invalid.example/diff"',
  );
  await expect(file("literal.html").locator("script, img")).toHaveCount(0);
  expect(await page.evaluate("window.diffExecuted")).toBeUndefined();
  expect(requests.filter((url) => url.includes("invalid.example"))).toEqual([]);
  await file("long.txt").locator("summary").click();
  await expect(file("long.txt").locator("[data-line]").first()).toBeVisible();
  await expect(file("long.txt").locator("[data-expand-button]")).toHaveCount(0);
  await expect(file("long.txt").locator("[data-line]")).not.toHaveCount(65);
  expect(await page.evaluate("document.documentElement.scrollWidth <= innerWidth")).toBe(true);
});
