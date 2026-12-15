import { quitStandIn } from "./native-stand-in";
import { expect, test } from "./test";

test("closing asks before interrupting conversations, and staying keeps Catch open", async ({ page }) => {
  await quitStandIn(page, 2);
  await page.goto("/");
  const question = page.getByRole("alertdialog", { name: "关闭 Catch？" });
  await expect(question).toContainText("有 2 个对话还在进行，关闭 Catch 会中断它们。");
  await expect(question.getByRole("button", { name: "继续关闭" })).toBeVisible();
  await question.getByRole("button", { name: "取消" }).click();
  await expect(question).toBeHidden();
  await expect(page.getByRole("heading", { name: /^今天/ })).toBeVisible();

  await page.reload();
  await expect(question).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(question).toBeHidden();

  await page.reload();
  await question.getByRole("button", { name: "继续关闭" }).click();
  await expect(page.getByRole("status").filter({ hasText: "正在停止对话和同步…" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("alertdialog", { name: "正在关闭 Catch" })).toBeVisible();
});

const quitFailureCopy = [
  {
    locale: "zh-CN",
    confirm: "继续关闭",
    title: "还无法确认后台工作已结束",
    message: "可以重试，或仍然退出。",
    details: "详情",
    quitAnyway: "仍然退出",
    retry: "重试",
    installWords: /安装|更新/,
  },
  {
    locale: "en-US",
    confirm: "Close anyway",
    title: "Could not confirm that background work ended",
    message: "Retry, or quit anyway.",
    details: "Details",
    quitAnyway: "Quit anyway",
    retry: "Retry",
    installWords: /install|update/i,
  },
];

for (const copy of quitFailureCopy) {
  test.describe(copy.locale, () => {
    test.use({ locale: copy.locale });

    test("an unconfirmed quit offers retry or quitting anyway", async ({ page }) => {
      await quitStandIn(page, 1, { failure: true });
      await page.goto("/");
      await page.getByRole("button", { name: copy.confirm }).click();
      const details = page.getByRole("button", { name: copy.details, exact: true });
      const failure = page.getByRole("alertdialog").filter({ has: details });
      const code = failure.locator(".details-block").getByText(/BACKEND_EXIT_UNCONFIRMED/);
      await expect(details).toBeVisible();
      await expect(details).toHaveAttribute("aria-expanded", "false");
      await expect(failure.getByText(/BACKEND_EXIT_UNCONFIRMED/)).toHaveCount(0);
      await details.click();
      await expect(code).toBeVisible();
      await expect(failure).not.toContainText(copy.installWords);
      await expect(failure).toHaveAccessibleName(copy.title);
      await expect(failure).toContainText(copy.message);

      await page.keyboard.press("Escape");
      await expect(failure).toBeVisible();
      await expect(failure.getByRole("button", { name: copy.quitAnyway })).toBeEnabled();
      await failure.getByRole("button", { name: copy.retry }).click();
      await expect(failure).toBeVisible();
    });
  });
}

test("a choice that is still running keeps keyboard focus", async ({ page }) => {
  await quitStandIn(page, 2, { pending: true });
  await page.goto("/");
  const question = page.getByRole("alertdialog", { name: "关闭 Catch？" });
  const stay = question.getByRole("button", { name: "取消" });
  await stay.focus();
  await page.keyboard.press("Enter");
  await expect(stay).toHaveAttribute("aria-busy", "true");
  await expect(stay).toHaveAttribute("aria-disabled", "true");
  await expect(stay).toBeFocused();
});
