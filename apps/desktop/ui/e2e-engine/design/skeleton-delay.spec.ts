import { openStreamingConversation } from "./sample";
import { control, designNow, expect, startOver, test } from "./test";

for (const library of [false, true]) {
  test(`${library ? "switching Markdown" : "opening a conversation"} shows its skeleton after 300ms`, async ({
    page,
  }) => {
    await startOver({ start: "markdown-library" });
    await page.goto("/");
    if (library) {
      await openStreamingConversation(page);
      await expect(page.locator(".transcript")).toBeVisible();
      await page.getByRole("button", { name: "阅读会话库" }).click();
      await expect(page.locator(".library-author").first()).toBeVisible();
      await expect.poll(() => page.locator(".library-leaf").count()).toBeGreaterThan(1);
    } else {
      await page.getByRole("button", { name: "全部项目", exact: true }).click();
      await expect(page.getByRole("button", { name: /^把 Codex 适配器改成流式读取/ })).toBeVisible();
    }
    const method = library ? "libraryBody" : "chatHistory";
    await control({ method, hold: true });
    await page.clock.install({ time: designNow });
    await page.clock.pauseAt(new Date(designNow.getTime() + 1000));
    if (library) await page.locator(".library-leaf:not([aria-current])").first().click();
    else await page.getByRole("button", { name: /^把 Codex 适配器改成流式读取/ }).click();

    const skeleton = page.locator(library ? ".library-prose .skeleton" : ".transcript-skeleton");
    await expect(skeleton).toBeAttached();
    await expect(skeleton).toBeHidden();
    await page.clock.runFor(299);
    await expect(skeleton).toBeHidden();
    await page.clock.runFor(1);
    await expect(skeleton).toBeVisible();
    await page.clock.resume();
    await control({ method });
    await expect(skeleton).toHaveCount(0);
    await expect(page.locator(library ? ".library-author" : ".transcript").first()).toBeVisible();
  });
}
