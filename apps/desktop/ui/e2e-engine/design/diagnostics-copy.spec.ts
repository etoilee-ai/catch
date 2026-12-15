import { appendFile } from "node:fs/promises";
import { join } from "node:path";
import { diagnosticText, diagnosticsCopyStandIn, openDiagnosticCopy } from "./diagnostics-copy-native";
import { codexFiles, isolatedCodex } from "./sample";
import { call, expect, homeDir, startOver, test } from "./test";

test("unknown events stay in source health without warning on a readable source", async ({ page }) => {
  const kind = "future_progress";
  await appendFile(
    join(await homeDir(), codexFiles.nginx),
    JSON.stringify({ type: "event_msg", payload: { type: kind } }) + "\n",
  );
  await expect
    .poll(async () => {
      const sources = (await call("sourceHealth")) as { unknown_records: { name: string }[] }[];
      return sources.flatMap((source) => source.unknown_records.map((record) => record.name));
    })
    .toContain(`event_msg:${kind}`);
  await diagnosticsCopyStandIn(page);
  await page.goto("/");
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page.getByRole("button", { name: "来源与项目", exact: true }).click();
  const sources = page.getByRole("list", { name: "Agent" });
  await expect(sources).toContainText("Codex");
  await expect(sources).not.toContainText(kind);
  await expect(sources.getByRole("button", { name: /读不了|诊断/ })).toHaveCount(0);
  await page.getByRole("button", { name: "查看诊断信息" }).click();
  const region = page.getByRole("region", { name: "诊断信息", exact: true });
  await expect(region.getByRole("button", { name: "复制诊断信息" })).toBeVisible();
  await region.getByRole("button", { name: "关闭诊断信息" }).click();
  await expect(region).toHaveCount(0);
});

test("diagnostics copy keeps the reviewed text readable and keyboard focus after a failed retry", async ({
  page,
}) => {
  await startOver({ faults: isolatedCodex });
  await diagnosticsCopyStandIn(page);
  await page.setViewportSize({ width: 900, height: 720 });
  await page.goto("/");
  const region = await openDiagnosticCopy(page);
  const copy = region.getByRole("button", { name: "复制诊断信息", exact: true });
  await copy.focus();
  await copy.press("Enter");
  await expect(copy).toHaveText("已复制");
  await expect(copy).toBeFocused();
  await expect
    .poll(() => page.evaluate(() => sessionStorage.getItem("diagnostic-copied-text")))
    .toBe(diagnosticText);
  await page.evaluate(() => sessionStorage.setItem("diagnostic-copy-state", "failed"));
  await copy.press("Enter");
  const failure = region.getByRole("alert");
  await expect(failure).toContainText("没能复制。请重试。");
  await expect(region.getByText("clipboard locked", { exact: true })).toHaveCount(0);
  await page.mouse.move(0, 0);
  await copy.blur();
  await copy.focus();
  const hint = region.getByRole("tooltip", { name: "复制诊断信息" });
  await expect(hint).toBeVisible();
  await expect
    .poll(async () => {
      const top = await hint.boundingBox();
      const bottom = await failure.boundingBox();
      return top !== null && bottom !== null && top.y + top.height <= bottom.y;
    })
    .toBe(true);
  await failure.getByRole("button", { name: "详情", exact: true }).click();
  await expect(failure.getByText("clipboard locked", { exact: true })).toBeVisible();
  await expect(region.locator(".diagnostics-text")).toHaveText(diagnosticText);
  await expect
    .poll(async () => {
      const text = await region.locator(".diagnostics-text").boundingBox();
      const control = await region.locator(".diagnostics-copy").boundingBox();
      return text !== null && control !== null && text.x + text.width <= control.x;
    })
    .toBe(true);
  await page.evaluate(() => sessionStorage.setItem("diagnostic-copy-state", "ready"));
  await copy.click();
  await expect(copy).toHaveText("已复制");
  await expect(failure).toHaveCount(0);
  await region.getByRole("button", { name: "关闭诊断信息" }).click();
  await expect(region).toHaveCount(0);
});
