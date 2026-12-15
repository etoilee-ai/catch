import { expect, test, control } from "./test";

const later = new Date("2026-11-25T16:38:00+08:00");
const target = /^把 Codex 适配器改成流式读取/;

for (const project of ["全部项目", "catch-playground"]) {
  for (const range of ["今天", "近 3 天", "近 7 天"]) {
    test(`locates a conversation from ${range} in ${project} and restores today`, async ({ page }) => {
      await page.clock.setFixedTime(later);
      await page.goto("/");
      await page
        .getByRole("navigation", { name: "页面" })
        .getByRole("button", { name: project, exact: true })
        .click();
      await page.getByRole("radio", { name: range, exact: true }).click();
      await page.getByRole("button", { name: "所有 Agent", exact: true }).click();
      await page.getByRole("menuitemradio", { name: "Codex", exact: true }).click();
      const search = page.getByRole("searchbox", { name: "搜索对话" });
      await search.fill("Codex");
      const title = page.getByRole("button", { name: target });
      const row = page.locator(".tree-row", { has: title });
      const locate = row.locator(".tree-timeline").getByRole("button", { name: /定位到.*会话/ });
      await expect(locate).toBeVisible();
      await locate.focus();
      await locate.press(range === "近 3 天" ? "Space" : "Enter");
      await expect(title).toBeFocused();
      await expect(
        page.getByRole("radio", { name: range === "今天" ? "日" : range.replace("近 ", ""), exact: true }),
      ).toHaveAttribute("aria-checked", "true");
      await expect(row).toHaveAttribute("data-located", "true");
      await expect(row.locator(".timeline-capsule[data-located]")).toBeVisible();
      await page.mouse.move(0, 0);
      const locatedBackground = await row.evaluate((element) => {
        const browser = globalThis as unknown as {
          getComputedStyle(element: unknown): { backgroundColor: string };
        };
        return browser.getComputedStyle(element).backgroundColor;
      });
      await row.hover();
      await expect(row).toHaveCSS("background-color", locatedBackground);
      await expect
        .poll(async () => {
          const label = await row.locator(".timeline-span-label").boundingBox();
          const axis = await row.locator(".tree-timeline").boundingBox();
          return !!label && !!axis && label.x >= axis.x && label.x + label.width <= axis.x + axis.width;
        })
        .toBe(true);
      await expect
        .poll(async () => {
          const label = await row.locator(".timeline-span-label").boundingBox();
          const capsules = await row.locator(".timeline-capsule").all();
          const bounds = await Promise.all(capsules.map((capsule) => capsule.boundingBox()));
          return (
            label !== null &&
            bounds.every(
              (capsule) =>
                capsule === null ||
                label.x + label.width <= capsule.x ||
                label.x >= capsule.x + capsule.width,
            )
          );
        })
        .toBe(true);
      await expect(row.locator(".timeline-capsule:not([data-located])").first()).toHaveCSS("opacity", "0.78");
      await expect(page.locator(".board-history")).toContainText("2026");
      await expect(page.locator(".timeline-now-label")).toHaveCount(0);
      await expect(page.getByRole("button", { name: "关闭，回到时间轴" })).toHaveCount(0);
      await expect(search).toHaveValue("Codex");
      await expect(
        page.locator(".board-toolbar").getByRole("button", { name: "Codex", exact: true }),
      ).toBeVisible();
      for (const span of ["日", "3 天", "7 天"]) {
        await page.getByRole("radio", { name: span, exact: true }).click();
        await expect(row.locator(".timeline-capsule[data-located]")).toBeVisible();
      }
      await title.click();
      await page.getByRole("button", { name: "关闭，回到时间轴", exact: true }).click();
      await expect(row.locator(".timeline-capsule[data-located]")).toBeVisible();
      await page.getByRole("button", { name: "回到今天" }).click();
      await expect(page.getByRole("radio", { name: "近 7 天" })).toHaveAttribute("aria-checked", "true");
      await expect(row).not.toHaveAttribute("data-located");
      await expect(locate).toBeVisible();
      await expect(search).toHaveValue("Codex");
      await expect(page.locator(".timeline-now-label")).toBeVisible();
    });
  }
}

test("keeps the list readable while historical activity waits, and retries its failure", async ({ page }) => {
  await page.clock.setFixedTime(later);
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "页面" })
    .getByRole("button", { name: "catch-playground", exact: true })
    .click();
  const title = page.getByRole("button", { name: target });
  const row = page.locator(".tree-row", { has: title });
  await expect(row.locator(".tree-timeline").getByRole("button", { name: /定位到.*会话/ })).toBeVisible();
  await control({ method: "sessionActivity", hold: true });
  await row
    .locator(".tree-timeline")
    .getByRole("button", { name: /定位到.*会话/ })
    .click();
  await expect(page.getByRole("status", { name: "正在读取时间线", exact: true })).toBeVisible();
  await expect(title).toBeVisible();
  await expect(page.getByRole("button", { name: "回到今天" })).toBeVisible();
  await control({
    method: "sessionActivity",
    hold: false,
    error: { kind: "failed", message: "timeline test failure" },
  });
  await expect(page.getByRole("alert")).toContainText("读不到对话的时间");
  await expect(title).toBeVisible();
  await control({ method: "sessionActivity" });
  await page.getByRole("button", { name: "重试", exact: true }).click();
  await expect(row.locator(".timeline-capsule[data-located]")).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("keeps a long capsule reachable beside its hover label", async ({ page }) => {
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "页面" })
    .getByRole("button", { name: "catch-playground", exact: true })
    .click();
  await page.getByRole("radio", { name: "今天", exact: true }).click();
  const row = page.locator(".tree-row", { has: page.getByRole("button", { name: /^主窗口改/ }) });
  await expect(row.locator(".timeline-capsule").first()).toBeVisible();
  await row.hover();
  await expect
    .poll(async () => {
      const label = await row.locator(".timeline-span-label").boundingBox();
      const capsules = await row.locator(".timeline-capsule").all();
      const bounds = await Promise.all(capsules.map((capsule) => capsule.boundingBox()));
      return (
        label !== null &&
        bounds.every(
          (capsule) =>
            capsule === null || label.x + label.width <= capsule.x || label.x >= capsule.x + capsule.width,
        )
      );
    })
    .toBe(true);
});
