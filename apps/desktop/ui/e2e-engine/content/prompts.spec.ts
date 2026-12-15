import { expect, test } from "./test";

const project = "long-read";

test("locates the prompt in its conversation and returns to the filtered list", async ({ page }) => {
  await page.clock.install();
  await page.goto("/");
  await page.getByRole("button", { name: "我的提示词" }).click();
  const search = page.getByRole("searchbox", { name: "搜索提示词" });
  await search.fill("50MB");
  await page.getByRole("button", { name: "所有项目", exact: true }).click();
  await page.getByRole("menuitemradio", { name: /^long-read/ }).click();
  const prompt = page.getByRole("listitem").filter({ hasText: /超过 50MB 的会话文件不要一次读进内存/ });
  const source = prompt.getByRole("button", { name: /^打开来源对话/ });
  await source.press("Enter");
  await expect(page.getByRole("button", { name: "接着做", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: project, exact: true })).toBeVisible();
  const highlighted = page.locator("[data-prompt-target]");
  await expect(highlighted).toContainText("超过 50MB 的会话文件不要一次读进内存");
  await expect(highlighted).toBeInViewport();
  // This transcript repeats the same text in later turns.
  await expect(highlighted).toHaveAttribute("data-index", "0");
  const border = () =>
    highlighted.locator("article.message").evaluate((message) => {
      const browser = globalThis as unknown as {
        getComputedStyle(element: unknown, pseudo: string): Record<string, string>;
      };
      const style = browser.getComputedStyle(message, "::after");
      return {
        animation: style.animationName,
        inset: style.inset,
        border: style.borderTopStyle,
        delay: parseFloat(style.animationDelay ?? ""),
      };
    });
  await expect
    .poll(border)
    .toMatchObject({ animation: "source-target-pulse", inset: "0px", border: "solid" });
  await page.clock.fastForward(1200);
  const transcript = page.locator(".transcript");
  // Use reader input: bare scrollTop writes are indistinguishable from browser layout movement
  // while mounting virtual rows changes the measured content height.
  const scrollTo = async (bottom: boolean) => {
    await transcript.hover({ position: { x: 50, y: 100 } });
    const height = await transcript.evaluate(
      (element) => (element as unknown as { scrollHeight: number }).scrollHeight,
    );
    await page.mouse.wheel(0, bottom ? height : -height);
  };
  await scrollTo(true);
  await expect(highlighted).toHaveCount(0);
  await scrollTo(false);
  await expect(highlighted).toBeInViewport();
  await expect.poll(async () => (await border()).delay).toBeLessThan(-1);

  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect.poll(border).toMatchObject({ animation: "none", inset: "0px", border: "solid" });
  await page.clock.fastForward(3500);
  await expect(highlighted).toHaveCount(0);
  const back = page.getByRole("button", { name: "返回我的提示词", exact: true });
  await expect(back).toBeFocused();
  await back.press("Enter");
  await expect(search).toHaveValue("50MB");
  await expect(page.getByRole("main").getByRole("button", { name: project, exact: true })).toBeVisible();
  await expect(source).toBeFocused();
});
