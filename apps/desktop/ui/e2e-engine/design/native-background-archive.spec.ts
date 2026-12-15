import { backgroundArchiveStandIn } from "./background-archive-native";
import { test, expect, startOver } from "./test";

test.use({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15" });

for (const enabled of [false, true]) {
  test(`unreadable background preference retries reads and explicitly recovers to ${enabled}`, async ({
    page,
  }) => {
    await backgroundArchiveStandIn(page, "read-failed");
    await page.goto("/");
    await page.getByRole("button", { name: "设置", exact: true }).click();
    await expect(page.getByText("没能读取后台收集设置")).toBeVisible();
    await expect(page.getByRole("switch", { name: /退出 Catch 后/ })).toHaveCount(0);
    await page.getByRole("button", { name: "重新读取", exact: true }).click();
    await expect
      .poll(() => page.evaluate(() => Number(sessionStorage.getItem("collector-reads"))))
      .toBeGreaterThan(1);
    expect(await page.evaluate(() => sessionStorage.getItem("collector-saves"))).toBe("0");
    await page.getByRole("button", { name: enabled ? "开启后台收集" : "关闭后台收集", exact: true }).click();
    await expect(page.getByRole("switch", { name: /退出 Catch 后/ })).toBeChecked({ checked: enabled });
    expect(await page.evaluate(() => sessionStorage.getItem("collector-saves"))).toBe("1");
  });
}

test("reopening settings observes system denial without rewriting the choice", async ({ page }) => {
  await backgroundArchiveStandIn(page, "ready");
  await page.goto("/");
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await expect(page.getByRole("switch", { name: /退出 Catch 后/ })).toBeChecked();
  await page.evaluate(() => sessionStorage.setItem("collector-mode", "requires_approval"));
  await page.getByRole("button", { name: "来源与项目", exact: true }).click();
  await page.getByRole("button", { name: "通用", exact: true }).click();
  await expect(page.getByText(/macOS 未授权/)).toBeVisible();
  await expect(page.getByRole("switch", { name: /退出 Catch 后/ })).toBeChecked();
  await page.getByRole("button", { name: "打开系统设置" }).click();
  expect(await page.evaluate(() => sessionStorage.getItem("login-items"))).toBe("opened");
  await page.evaluate(() => {
    sessionStorage.setItem("collector-mode", "ready");
    (globalThis as unknown as { dispatchEvent(event: Event): void }).dispatchEvent(new Event("focus"));
  });
  await expect(page.getByText(/macOS 未授权/)).toHaveCount(0);
  expect(await page.evaluate(() => sessionStorage.getItem("collector-saves"))).toBe("0");
});

for (const mode of ["read-failed", "ready"] as const) {
  test(`onboarding shows an unknown collection notice after ${mode}`, async ({ page }) => {
    await startOver({ start: "first-run" });
    await backgroundArchiveStandIn(page, mode);
    await page.goto("/");
    if (mode === "ready") {
      await expect(page.getByText(/退出 Catch 后/)).toBeVisible();
      await page.evaluate(() => {
        sessionStorage.setItem("collector-mode", "read-failed");
        (globalThis as unknown as EventTarget).dispatchEvent(new Event("visibilitychange"));
      });
    }
    await expect(page.getByText(/暂时无法确认后台收集状态/)).toBeVisible();
    await expect(page.getByText(/退出 Catch 后/)).toHaveCount(0);
    await expect(page.getByRole("button", { name: "进入 Catch", exact: true })).toBeEnabled();
    expect(await page.evaluate(() => sessionStorage.getItem("collector-saves"))).toBe("0");
  });
}

test("a missing background job can be retried without changing permissions", async ({ page }) => {
  await backgroundArchiveStandIn(page, "not_loaded");
  await page.goto("/");
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await expect(page.getByText(/后台任务未加载/)).toBeVisible();
  await expect(page.getByRole("switch", { name: /退出 Catch 后/ })).toBeChecked();
  await page.getByRole("button", { name: "重新加载", exact: true }).click();
  await expect(page.getByText(/后台任务未加载/)).toHaveCount(0);
  await expect(page.getByRole("switch", { name: /退出 Catch 后/ })).toBeChecked();
  expect(await page.evaluate(() => sessionStorage.getItem("collector-saves"))).toBe("1");
});

test("first run can manage collection in place and keeps the saved choice in Settings", async ({ page }) => {
  await startOver({ start: "first-run" });
  await backgroundArchiveStandIn(page, "ready");
  await page.goto("/");
  await page.getByRole("button", { name: "管理数据" }).click();
  const toggle = page.getByRole("switch", { name: "退出 Catch 后收集新对话" });
  await expect(toggle).toBeChecked();
  await page.getByRole("button", { name: "收集说明" }).click();
  await expect(page.getByText(/软链接/)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByText(/软链接/)).toHaveCount(0);
  await toggle.press("Space");
  await expect(toggle).not.toBeChecked();
  await page.getByRole("button", { name: "收起", exact: true }).click();
  await expect(page.getByText(/退出 Catch 后仍/)).toHaveCount(0);
  await page.getByRole("button", { name: "进入 Catch" }).click();
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await expect(toggle).not.toBeChecked();
  expect(await page.evaluate(() => sessionStorage.getItem("collector-saves"))).toBe("1");
  await page.getByText("退出 Catch 后收集新对话", { exact: true }).click();
  await expect(toggle).toBeChecked();
  expect(await page.evaluate(() => sessionStorage.getItem("collector-saves"))).toBe("2");
});
