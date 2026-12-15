// Inline JSON the agent wrote stays literal code, in history and once reopened, beside a real
// file reference.
import { continueHere, inlineJson, openConversation, titles } from "./conversation";
import { expect, test } from "./test";

test("keeps native inline JSON literal in history and continuation through copy and file navigation", async ({
  page,
}) => {
  await openConversation(page, titles.references);
  await page.locator(".message-text code").filter({ hasText: inlineJson }).scrollIntoViewIfNeeded();
  for (const connected of [false, true]) {
    if (connected) await continueHere(page);
    const code = page.locator(".message-text code").filter({ hasText: inlineJson });
    await expect(code).toHaveText(inlineJson);
    await expect(page.getByRole("button", { name: `预览文件：${inlineJson}`, exact: true })).toHaveCount(0);
    const message = page.locator("article").filter({ has: code });
    await message.hover();
    await message.getByRole("button", { name: "复制（脱敏）", exact: true }).click();
    await expect(message.getByRole("status")).toHaveText("已复制");
    const reference = page.getByRole("button", { name: "预览文件：codex.mjs:2", exact: true });
    await reference.click();
    const preview = page.getByRole("dialog", { name: "当前文件", exact: true });
    await expect(preview.locator("[data-line][data-selected-line]")).toHaveText(
      "for (const line of records) {",
    );
    await page.keyboard.press("Escape");
    await expect(preview).toHaveCount(0);
    await expect(reference).toBeFocused();
    await expect(code).toHaveText(inlineJson);
  }
});
