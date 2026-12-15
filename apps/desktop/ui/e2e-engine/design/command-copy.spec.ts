import { focusWithKeyboard } from "../keyboard-focus";
import { commandCopyStandIn } from "./command-copy-native";
import { npmUpdateCommand, updateCommand } from "./cli-update-native";
import { openStreamingConversation } from "./sample";
import { expect, test } from "./test";

test("command copy stays light and names the exact installation method for keyboard users", async ({
  page,
}) => {
  await commandCopyStandIn(page);
  await page.setViewportSize({ width: 960, height: 720 });
  await page.goto("/");
  await openStreamingConversation(page);
  await page.getByRole("button", { name: "查看手动更新步骤" }).click();
  for (const [method, command] of [
    ["npm", npmUpdateCommand],
    ["Homebrew", updateCommand],
  ]) {
    const label = `复制 ${method} 更新命令`;
    const button = page.getByRole("button", { name: label });
    await expect(button).toBeVisible();
    await expect(button).toHaveCSS("border-top-color", "rgba(0, 0, 0, 0)");
    await focusWithKeyboard(button);
    const tooltip = page.getByRole("tooltip", { name: label });
    await expect(tooltip).toBeVisible();
    await expect(tooltip).toBeInViewport({ ratio: 1 });
    await button.press("Enter");
    await expect.poll(() => page.evaluate(() => sessionStorage.getItem("copied-cli-command"))).toBe(command);
    await expect(button).toHaveText("已复制");
    await expect(button).toBeFocused();
    await expect(tooltip).toHaveText(label);
  }
  await expect(page.getByRole("button", { name: "检查并继续" })).toBeVisible();
});

test("a command copy failure replaces success feedback and can be retried in place", async ({ page }) => {
  await commandCopyStandIn(page);
  await page.goto("/");
  await openStreamingConversation(page);
  await page.getByRole("button", { name: "查看手动更新步骤" }).click();
  const button = page.getByRole("button", { name: "复制 npm 更新命令" });
  await button.click();
  await expect(button).toHaveText("已复制");
  await page.evaluate(() => sessionStorage.setItem("command-copy-state", "failed"));
  await button.click();
  await expect(page.getByRole("alert")).toHaveText("未能复制，请重试。");
  await expect(button).toHaveText("");
  await page.mouse.move(0, 0);
  await button.blur();
  await focusWithKeyboard(button);
  const hint = page.getByRole("tooltip", { name: "复制 npm 更新命令" });
  await expect(hint).toBeVisible();
  await expect
    .poll(async () => {
      const tooltip = await hint.boundingBox();
      const error = await page.getByRole("alert").boundingBox();
      return tooltip !== null && error !== null && tooltip.y + tooltip.height <= error.y;
    })
    .toBe(true);
  await page.evaluate(() => sessionStorage.setItem("command-copy-state", "ready"));
  await button.click();
  await expect(button).toHaveText("已复制");
  await expect(page.getByRole("alert")).toHaveCount(0);
});

for (const theme of ["dark", "light"] as const) {
  test(`manual recovery starts collapsed and keyboard expansion keeps history readable in ${theme}`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: theme });
    await commandCopyStandIn(page);
    await page.goto("/");
    await openStreamingConversation(page);
    const reveal = page.getByRole("button", { name: "查看手动更新步骤" });
    const history = page.getByRole("group", { name: "对话记录" }).getByRole("article").first();
    await expect(reveal).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator(".cli-update-command")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "检查并继续" })).toHaveCount(0);
    await expect(history).toBeVisible();
    await reveal.focus();
    await reveal.press("Enter");
    const collapse = page.getByRole("button", { name: "收起手动更新步骤" });
    await expect(collapse).toBeFocused();
    await expect(collapse).toHaveAttribute("aria-expanded", "true");
    await expect(page.locator(".cli-update-command")).toHaveCount(2);
    await expect(page.getByText(/请选择原来的安装方式，只运行对应的一条更新命令/)).toBeVisible();
    await expect(page.getByRole("button", { name: "检查并继续" })).toBeVisible();
    await collapse.press("Space");
    await expect(reveal).toBeFocused();
    await expect(page.locator(".cli-update-command")).toHaveCount(0);
    await expect(history).toBeVisible();
  });
}
