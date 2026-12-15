// Files whose parser stops are isolated by the engine (`isolate` fault); history read before stays
// readable, and 重试 or a rescan reads them again once repaired (the fault cleared).
import { isolatedCodex as isolated, openStreamingConversation } from "./sample";
import { expect, setFaults, startOver, test } from "./test";

test("quarantined files keep history readable and 重试 retries repaired files", async ({ page }) => {
  await startOver({ faults: isolated });
  await page.goto("/");
  await openStreamingConversation(page);
  await expect(page.locator(".transcript")).toBeVisible();
  const history = await page.locator(".transcript").innerText();
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page.getByRole("button", { name: "来源与项目", exact: true }).click();
  const details = page.getByRole("region", { name: "Codex · 2 个记录读不了" });
  await expect(details).toHaveCount(0);
  await page.getByRole("button", { name: "2 个记录读不了 ›" }).click();
  await expect(details).toContainText("其余 4 个不受影响。");
  // Catch's code says why, in the UI's words; there are no system words to show behind 「详情」.
  await expect(details.getByText(/^解析时出错，已隔离/)).toHaveCount(2);
  await expect(details.getByRole("button", { name: "详情" })).toHaveCount(0);
  await setFaults({});
  await details.getByRole("button", { name: "重试" }).click();
  await expect(page.getByRole("button", { name: "2 个记录读不了 ›" })).toHaveCount(0);
  await expect(details).toHaveCount(0);
  await page.getByRole("button", { name: "返回", exact: true }).click();
  await expect(page.locator(".transcript")).toHaveText(history, { useInnerText: true });
});

test("the unreadable files notice opens them in settings", async ({ page }) => {
  await startOver({ faults: isolated });
  await page.goto("/");
  const notice = page.getByRole("alert").filter({ hasText: "Codex 有 2 处读不了，已读到的会话照常显示。" });
  await expect(notice).toBeVisible();
  await page.getByRole("button", { name: "查看", exact: true }).click();
  const details = page.getByRole("region", { name: "Codex · 2 个记录读不了" });
  await expect(details.getByText(/^解析时出错，已隔离/)).toHaveCount(2);
  await expect(notice).toHaveCount(0);
});

test("first-run rescan retries quarantined files while keeping discovered projects", async ({ page }) => {
  await startOver({ faults: isolated, start: "first-run" });
  await page.goto("/");
  const projects = page.getByRole("list", { name: "找到的项目" });
  await expect(projects).toBeVisible();
  const files = page.locator(".source-recovery-list li");
  await expect(files).toHaveCount(2);
  await expect(page.getByText(/catch-dev-server isolates/)).toHaveCount(0);
  await setFaults({});
  await page.getByRole("button", { name: "立即重新扫描" }).click();
  await expect(files).toHaveCount(0);
  await expect(projects).toBeVisible();
});
