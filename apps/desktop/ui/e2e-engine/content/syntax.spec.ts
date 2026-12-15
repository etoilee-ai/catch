// The agent's code in Markdown and the file it names share the syntax colors, loaded lazily under
// the packaged CSP on the real engine.
import { guardPierreRuntime } from "../support/pierreSafety";
import { openConversation, titles } from "./conversation";
import { expect, test } from "./test";

for (const colorScheme of ["dark", "light"] as const) {
  test(`shares syntax colors across Markdown and file previews in ${colorScheme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    const { requests, assertSafe } = await guardPierreRuntime(page);
    await page.goto("/");
    expect(requests.some((url) => /\/(?:javascript|HighlightedCode)-/.test(url))).toBe(false);
    await openConversation(page, titles.references);
    const keyword = page.locator('.markdown-content pre code span[style*="token-keyword"]').first();
    await expect(keyword).toHaveText("const");
    await expect(keyword).toHaveCSS(
      "color",
      await page.evaluate<string>(`(() => {
        const element = document.createElement("span");
        element.style.color = "var(--color-syntax-keyword)";
        document.body.append(element);
        const color = getComputedStyle(element).color;
        element.remove();
        return color;
      })()`),
    );
    expect(requests.filter((url) => /\/javascript-[^/]+\.js$/.test(url))).toHaveLength(2);
    expect(requests.some((url) => /\/(?:python|rust|cpp|typescript)-/.test(url))).toBe(false);
    await page.getByRole("button", { name: /^预览文件：codex\.mjs:2$/u }).click();
    const fileKeyword = page.locator('.plain-file [data-line] span[style*="token-keyword"]').first();
    await expect(fileKeyword).toHaveText("const");
    await expect(page.locator('[data-line="2"][data-selected-line]')).toBeVisible();
    const before = await page.evaluate<string>(
      `getComputedStyle(document.querySelector(".plain-file").shadowRoot.querySelector('[data-line] span[style*="token-keyword"]')).color`,
    );
    await page.evaluate<void, "dark" | "light">(
      (value: "dark" | "light") => (globalThis as unknown as Window).catchTheme.setPreference(value),
      colorScheme === "dark" ? "light" : "dark",
    );
    await expect(fileKeyword).not.toHaveCSS("color", before);
    await page.keyboard.press("Escape");
    expect(requests.filter((url) => /\/javascript-[^/]+\.js$/.test(url))).toHaveLength(2);
    await assertSafe();
  });
}

test("keeps oversized Markdown readable without loading a grammar", async ({ page }) => {
  const { requests, assertSafe } = await guardPierreRuntime(page);
  await openConversation(page, titles.oversized);
  await expect(page.locator(".markdown-content pre code")).toContainText("const line = 1;");
  await expect(page.locator(".markdown-content pre code span[style]")).toHaveCount(0);
  expect(requests.some((url) => /\/(?:javascript|HighlightedCode)-/.test(url))).toBe(false);
  await assertSafe();
});

test("keeps readable code when the highlighter chunk cannot load", async ({ page }) => {
  await page.route("**/javascript-*.js", (route) => route.abort());
  await openConversation(page, titles.references);
  await expect(page.locator(".markdown-content pre code")).toContainText(
    "const stream = createReadStream(path);",
  );
  await expect(page.locator(".markdown-content pre code span[style]")).toHaveCount(0);
  await expect(page.getByRole("alert")).toHaveCount(0);
});
