import { settled } from "../support/settle";
import { updateStandIn } from "./native-stand-in";
import { expect, test } from "./test";

test("switching interface language selects the matching downloaded notes", async ({ page }) => {
  await updateStandIn(
    page,
    false,
    false,
    "## 0.1.1\n\n### 简体中文\n\n- **资料搜索**：按标题查找。\n\n### English\n\n- **Search**: Find by title.",
  );
  await page.goto("/");
  await page.getByRole("button", { name: "设置，有未读更新" }).click();
  const notes = page.locator(".update-notes");
  await expect(notes).toHaveText("资料搜索：按标题查找。");
  await page.getByRole("combobox", { name: "界面语言" }).selectOption("en");
  await expect(notes).toHaveText("Search: Find by title.");
  await expect(notes.locator("strong")).toHaveText("Search");
  await page.getByRole("combobox", { name: "Interface language" }).selectOption("system");
  await expect(notes).toHaveText("资料搜索：按标题查找。");
});

for (const phase of ["downloading", "installing"] as const) {
  test(`the target version stays visible while ${phase}`, async ({ page }) => {
    await updateStandIn(page, false, false, undefined, phase);
    await page.goto("/");
    await page.getByRole("button", { name: /^设置(?:，有未读更新)?$/ }).click();
    await settled(page);
    if (phase === "installing") await page.getByRole("button", { name: "重启更新" }).click();
    const card = page.locator(".update-card");
    await expect(card.getByRole("status")).toContainText(
      phase === "downloading" ? "正在下载" : "正在安装并重启",
    );
    await expect(card.getByRole("status")).toContainText("v0.1.1");
    await expect.poll(async () => ((await card.textContent()) ?? "").match(/0\.1\.1/gu)?.length).toBe(1);
    await expect(card.getByText("NEW", { exact: true })).toBeVisible();
  });
}

test("an update stays in General after its notification is read", async ({ page }) => {
  await updateStandIn(page);
  await page.goto("/");
  await expect(page.getByRole("heading", { name: /^今天/ })).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await page.getByRole("button", { name: "设置，有未读更新" }).click();
  await expect(page.getByRole("heading", { name: "通用" })).toBeVisible();
  await expect(page.getByRole("button", { name: "通用", exact: true })).toHaveAttribute(
    "aria-current",
    "true",
  );
  await expect(page.getByText("当前版本 v0.1.0")).toBeVisible();
  const card = page.locator(".update-card");
  await expect(card.getByText("当前版本 v0.1.0")).toBeVisible();
  await expect(card.getByText("NEW", { exact: true })).toBeVisible();
  await expect(card.getByText("资料搜索", { exact: true })).toHaveJSProperty("tagName", "STRONG");
  await expect.poll(async () => ((await card.textContent()) ?? "").match(/0\.1\.1/gu)?.length).toBe(1);
  await expect(card.getByRole("heading", { name: "更新内容" })).toHaveCount(0);
  await expect(
    page.getByRole("listitem").filter({ hasText: "全局搜索支持按资料标题查找来源对话。" }),
  ).toBeVisible();

  await page.getByRole("button", { name: "返回" }).click();
  await expect(page.getByRole("button", { name: "设置，有未读更新" })).toHaveCount(0);
  await page.reload();
  await page.getByRole("button", { name: "更新说明" }).click();
  await expect(page.locator(".update-card").getByRole("status")).toContainText("v0.1.1 已下载");
  await expect(page.getByRole("button", { name: "重启更新" })).toHaveAttribute("data-variant", "tonal");
  await page.getByRole("button", { name: "返回" }).click();
  await expect(page.getByRole("heading", { name: /^今天/ })).toBeVisible();
  await page.getByRole("button", { name: "重启更新 · v0.1.1" }).click();
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem("update-restarted"))).toBe("true");
  await expect(page.getByRole("heading", { name: /^今天/ })).toBeVisible();
});

test("an unconfirmed backend exit leaves the update downloaded and offers retry", async ({ page }) => {
  await updateStandIn(page, true);
  await page.goto("/");
  await page.getByRole("button", { name: "设置，有未读更新" }).click();
  await settled(page);
  await expect(page.getByText("更新已在后台下载，重启后生效。")).toBeVisible();
  await page.getByRole("button", { name: "重启更新" }).click();
  await expect(page.getByRole("alert")).toContainText("还无法确认对话和同步已结束，尚未安装更新");
  await expect(page.getByRole("status").filter({ hasText: "v0.1.1 已下载" })).toBeVisible();
  await expect(page.getByRole("button", { name: "重启更新" })).toBeEnabled();
});

for (const failed of [false, true]) {
  test(`release compare links ${failed ? "explain opener failures" : "use the native opener"}`, async ({
    page,
  }) => {
    await updateStandIn(page, false, failed);
    await page.goto("/");
    await page.getByRole("button", { name: /^设置(?:，有未读更新)?$/ }).click();
    const link = page.getByRole("link", { name: "查看完整变更" });
    await expect(link).toBeVisible();
    // The sections above the notes finish reading after the notes show and move the link up.
    await settled(page);
    await link.click();
    if (!failed) {
      await expect
        .poll(() => page.evaluate(() => sessionStorage.getItem("opened-update-link")))
        .toBe(await link.getAttribute("href"));
      return;
    }
    await expect(page.getByRole("alert")).toContainText("没能打开链接");
    await expect(page.getByText("全局搜索支持按资料标题查找来源对话。")).toBeVisible();
    await expect(page.getByText("No browser is configured")).toHaveCount(0);
    await page.getByRole("button", { name: "详情" }).click();
    await expect(page.getByText("No browser is configured")).toBeVisible();
  });
}

test("updating asks only for running conversations and Later leaves them running", async ({ page }) => {
  await updateStandIn(page, false, false, undefined, undefined, 2);
  await page.goto("/");
  await page.getByRole("button", { name: "重启更新 · v0.1.1" }).click();
  const dialog = page.getByRole("alertdialog", { name: "停止对话并更新？" });
  await expect(dialog).toContainText("有 2 个对话还在进行");
  await dialog.getByRole("button", { name: "稍后" }).click();
  await expect(dialog).not.toBeVisible();
  expect(await page.evaluate(() => sessionStorage.getItem("update-prepared"))).toBeNull();
  expect(await page.evaluate(() => sessionStorage.getItem("update-installed"))).toBeNull();
  await page.getByRole("button", { name: "重启更新 · v0.1.1" }).click();
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).not.toBeVisible();
  await page.getByRole("button", { name: "重启更新 · v0.1.1" }).click();
  await dialog.getByRole("button", { name: "停止并更新" }).click();
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem("update-restarted"))).toBe("true");
});
