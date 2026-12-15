// A tool's full output while the real catch-chat keeps revising it: the scripted agent's stepped
// turn sends newer output for a failed run, and `chatDetail` is held to stand for a slow read.
import {
  openDetailOutput,
  outputs,
  refuseFirstCopy,
  reviseOutput,
} from "../../scripts/detail-refresh-screens";
import { control, expect, stepAgent, test } from "./test";

const engine = { control, stepAgent };

test("retains expanded output while running, refreshes explicitly and converges after late frames", async ({
  page,
}) => {
  await page.goto("/");
  const failed = await openDetailOutput(page, engine);
  const output = failed.locator(".message-text > pre");
  await expect(output).toHaveText(outputs.first);
  const node = await output.elementHandle();
  const copy = failed.getByRole("button", { name: "复制（脱敏）" });
  await copy.focus();
  await reviseOutput(engine, outputs.newer);
  await expect(failed.getByText(/当前显示上次读取的输出/)).toBeVisible();
  await expect(output).toHaveText(outputs.first);
  expect(await output.evaluate((element, old) => element === old, node)).toBe(true);
  await expect(copy).toBeFocused();
  await failed.getByRole("button", { name: "读取最新输出" }).click();
  await expect(failed.getByText(/当前显示上次读取的输出/)).toHaveCount(0);
  await expect(output).toHaveText(outputs.newer);
  // The last frames come as the turn ends; the ended turn reads them without being asked.
  await reviseOutput(engine, outputs.latest, "end_turn");
  await expect(page.getByRole("button", { name: "发送", exact: true })).toBeVisible();
  await expect(output).toHaveText(outputs.latest);
  await expect(failed.getByText(/当前显示上次读取的输出/)).toHaveCount(0);
});

for (const outcome of ["resolve", "reject"] as const) {
  test(`explains a superseded explicit read after ${outcome} and lets the user retry`, async ({ page }) => {
    await page.goto("/");
    const failed = await openDetailOutput(page, engine, { held: true });
    await reviseOutput(engine, outputs.newer);
    // The newer revision's preview arrives while the read of the older one is still held.
    await expect(failed.getByText(outputs.newer)).toBeVisible();
    await expect(failed.getByRole("status", { name: "正在读取输出" })).toBeVisible();
    await expect(failed.getByRole("button", { name: "展开完整输出" })).toBeEnabled();
    // Clearing the hold answers the read; an error put in its place fails it.
    await control(
      outcome === "resolve" ? { method: "chatDetail" } : { method: "chatDetail", error: interrupted },
    );
    await expect(failed.getByRole("alert")).toHaveText("输出已更新，请重试读取最新输出。");
    await control({ method: "chatDetail" });
    await reviseOutput(engine, outputs.latest, "end_turn");
    // The persistent alert alone does not acknowledge delivery of the newer snapshot.
    await expect(page.getByRole("button", { name: "发送", exact: true })).toBeVisible();
    await expect(failed.getByRole("alert")).toHaveText("输出已更新，请重试读取最新输出。");
    await failed.getByRole("button", { name: "展开完整输出" }).click();
    await expect(failed.getByRole("alert")).toHaveCount(0);
    await expect(failed.getByRole("status", { name: "正在读取输出" })).toHaveCount(0);
    await expect(failed.getByRole("button", { name: "展开完整输出" })).toHaveCount(0);
    await expect(failed.locator(".message-text > pre")).toHaveText(outputs.latest);
  });
}

/** A read the engine could not finish (`CommandError`). */
const interrupted = { kind: "store", reason: { code: "busy" }, retryable: true };

test("a clipboard error stays visible while final full output refreshes and copy can retry", async ({
  page,
}) => {
  await refuseFirstCopy(page);
  await page.goto("/");
  const failed = await openDetailOutput(page, engine);
  const output = failed.locator(".message-text > pre");
  const copy = failed.getByRole("button", { name: "复制（脱敏）" });
  await copy.click();
  // The sentence, then the 「详情」 that holds the clipboard's own words.
  const problem = failed.getByRole("alert");
  await expect(problem).toHaveText(/^复制失败，请重试复制。/);
  await expect(problem.getByRole("button", { name: "详情", exact: true })).toBeVisible();
  await reviseOutput(engine, outputs.newer, "end_turn");
  await expect(output).toHaveText(outputs.newer);
  await expect(problem).toHaveText(/^复制失败，请重试复制。/);
  await copy.click();
  await expect(failed.getByRole("alert")).toHaveCount(0);
  await expect(failed.getByRole("status").filter({ hasText: /^已复制$/ })).toBeVisible();
});
