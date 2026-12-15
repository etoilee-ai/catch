// Project edits on the real engine: the writer takes each and announces it with the edit's receipt,
// and the UI reads again from that announcement (ADR-0013).
import { expect, test, type Page } from "@playwright/test";
import { RETRY_MS } from "../src/api/engine-retry";

async function openSourceSettings(page: Page) {
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page.getByRole("button", { name: "来源与项目", exact: true }).click();
}

const leaveSettings = (page: Page) => page.getByRole("button", { name: "返回" }).click();

/** The row of the 项目 card for billing. */
const billingRow = (page: Page) =>
  page.getByRole("list", { name: "项目" }).locator(":scope > li").filter({ hasText: "~/work/billing" });

// The flows share one server: each starts from the fixture's store, even after a failed flow.
test.beforeEach(async ({ request }) => {
  const port = process.env.CATCH_ENGINE_PORT ?? "4180";
  expect((await request.post(`http://127.0.0.1:${port}/reset`)).status()).toBe(200);
});

for (const initialFailure of [false, true]) {
  test(`a project's new name, color and purpose are saved once the receipt comes back (${initialFailure ? "initial SSE 502" : "connected"})`, async ({
    page,
  }) => {
    const events = "**/__engine/events";
    let refused = false;
    let connected = false;
    let writes = 0;
    if (initialFailure) {
      page.on("response", (response) => {
        if (response.url().endsWith("/__engine/events") && response.ok()) connected = true;
      });
      page.on("request", (request) => {
        if (request.url().endsWith("/__engine/api/changeProject")) writes++;
      });
      // Chat and edit receipts use separate streams at the same URL. Refuse both until
      // Save is pending so the chat subscription cannot consume the only failure.
      await page.route(events, (route) => {
        refused = true;
        return route.fulfill({ status: 502, body: "unavailable" });
      });
    }
    await page.goto("/");
    await openSourceSettings(page);
    const row = billingRow(page);
    await row.getByRole("button", { name: /的更多操作$/ }).click();
    await row.getByRole("menuitem", { name: "改名称和颜色" }).click();
    const form = row.getByRole("form", { name: "改名称和颜色" });
    await form.getByRole("textbox", { name: "名称" }).fill("账单");
    await form.getByRole("radio", { name: "绿" }).check();
    await form.getByRole("textbox", { name: "这是做什么的" }).fill("每月对账和导出");
    const save = form.getByRole("button", { name: "保存" });
    await save.click();
    if (initialFailure) {
      await expect(save).toHaveAttribute("aria-busy", "true");
      expect(refused).toBe(true);
      expect(connected).toBe(false);
      expect(writes).toBe(0);
      await page.unroute(events);
    }
    // The form closes only when the save resolves, and the save waits for the announcement that
    // carries this edit's receipt; a refresh from the changes alone leaves it open. After a refused
    // handshake the save first waits for the stream to connect again, which takes RETRY_MS.
    await expect(form).toHaveCount(0, { timeout: initialFailure ? RETRY_MS + 5_000 : undefined });
    if (initialFailure) {
      expect(connected).toBe(true);
      expect(writes).toBe(1);
    }
    await expect(row.getByText("账单", { exact: true })).toBeVisible();

    // The rail shows the color the engine kept, and the project page what the user wrote it is for.
    await leaveSettings(page);
    const rail = page.getByRole("navigation", { name: "页面" });
    await expect(
      rail.getByRole("button", { name: /^账单/ }).locator('[data-project-color="green"]'),
    ).toBeVisible();
    await rail.getByRole("button", { name: "账单", exact: true }).click();
    await expect(page.getByText("每月对账和导出")).toHaveAttribute("title", "你写的");
  });
}

test("stop showing a project and show it again", async ({ page }) => {
  await page.goto("/");
  const billing = page
    .getByRole("navigation", { name: "页面" })
    .getByRole("button", { name: "billing", exact: true });
  await expect(billing).toBeVisible();

  await openSourceSettings(page);
  const row = page
    .getByRole("list", { name: "项目" })
    .locator(":scope > li")
    .filter({ hasText: "~/work/billing" });
  await row.getByRole("button", { name: /的更多操作$/ }).click();
  await row.getByRole("menuitem", { name: "不再显示这个项目" }).click();
  const confirm = row.getByRole("alertdialog", { name: "不再显示「billing」？" });
  await confirm.getByRole("button", { name: "不再显示", exact: true }).click();
  // The edit resolves only once the writer's announcement carries its receipt back.
  await expect(row).toHaveCount(0);
  await leaveSettings(page);
  await expect(billing).toHaveCount(0);

  await openSourceSettings(page);
  await page.getByRole("button", { name: "已隐藏的项目（1）" }).click();
  await page.getByRole("button", { name: /^重新显示「billing」/ }).click();
  await expect(row).toBeVisible();
  await expect(page.getByRole("button", { name: /已隐藏的项目/ })).toHaveCount(0);
  await leaveSettings(page);
  await expect(billing).toBeVisible();
});

/** Chooses `item` from the ⋯ menu of `row`. */
async function choose(row: ReturnType<typeof billingRow>, item: string) {
  await row.getByRole("button", { name: /的更多操作$/ }).click();
  await row.getByRole("menuitem", { name: item }).click();
}

test("exclude a directory after seeing how many conversations it deletes", async ({ page }) => {
  await page.goto("/");
  await openSourceSettings(page);
  // The preview's folder dialog answers billing's directory, which holds one conversation.
  await page.getByRole("button", { name: "添加" }).click();
  const confirm = page.getByRole("alertdialog", { name: "不再读取 ~/work/billing？" });
  await expect(confirm).toContainText("将从 Catch 删除在这里及其子目录发起的 1 个会话");
  await expect(confirm).toContainText("无法恢复");
  await confirm.getByRole("button", { name: "排除并删除" }).click();

  await expect(page.getByRole("status").filter({ hasText: "删除了 1 个会话" })).toBeVisible();
  await expect(page.getByRole("list", { name: "不读取的目录" })).toContainText("~/work/billing");
  await expect(billingRow(page)).toHaveCount(0);
});

test("merge a project in and undo it, and place an unclassified conversation and move it back", async ({
  page,
}) => {
  await page.goto("/");
  await openSourceSettings(page);
  const storefront = page
    .getByRole("list", { name: "项目" })
    .locator(":scope > li")
    .filter({ hasText: "~/work/storefront" });
  await choose(storefront, "和另一个项目合并");
  await storefront.getByRole("button", { name: "选要合进来的项目" }).click();
  await storefront.getByRole("menuitemradio", { name: "billing（~/work/billing）" }).click();
  await expect(storefront.getByRole("alertdialog")).toContainText("可以撤销");
  await storefront.getByRole("alertdialog").getByRole("button", { name: "合并" }).click();
  await expect(storefront.locator("code").first()).toHaveText("~/work/storefront  ·  ~/work/billing");

  await leaveSettings(page);
  const rail = page.getByRole("navigation", { name: "页面" });
  await expect(rail.getByRole("button", { name: "billing", exact: true })).toHaveCount(0);
  await rail.getByRole("button", { name: "storefront", exact: true }).click();
  await expect(
    page.getByRole("list", { name: "对话" }).getByRole("button", { name: "账单导出" }),
  ).toBeVisible();

  await openSourceSettings(page);
  await storefront.getByRole("button", { name: "2 个目录已合并" }).click();
  await storefront
    .getByRole("list", { name: "合进「storefront」的目录" })
    .getByRole("button", { name: /^取消合并/ })
    .click();
  const billing = billingRow(page);
  await expect(billing).toBeVisible();

  const unclassified = page.getByRole("list", { name: "项目" }).locator(":scope > li").last();
  await unclassified.getByRole("button", { name: "归到项目" }).click();
  const conversation = unclassified.getByRole("listitem").filter({ hasText: "帮我写一个重命名照片的小脚本" });
  await conversation.getByRole("button", { name: "归到项目" }).click();
  await conversation.getByRole("menuitemradio", { name: "billing（~/work/billing）" }).click();
  await expect(conversation).toHaveCount(0);

  const placedByHand = billing.getByRole("button", { name: "1 个对话是你归进来的" });
  await placedByHand.click();
  await billing.getByRole("button", { name: "移回未归类" }).click();
  // Its only conversation was placed away, so 未归类 comes back folded, holding it again.
  await expect(placedByHand).toHaveCount(0);
  await expect(unclassified).toContainText("1 个对话没有项目目录");
});
