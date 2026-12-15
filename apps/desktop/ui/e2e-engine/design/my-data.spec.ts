import { expect, startOver, test, call } from "./test";
import type { Api } from "../../src/api";
type Data = Awaited<ReturnType<Api["localData"]>>;

test("review storage, manage the single library, pause exports, stop collection and resume", async ({
  page,
}) => {
  await startOver({ start: "markdown-library" });
  await page.goto("/");
  await page.getByRole("button", { name: "设置", exact: true }).click();
  const data = page.getByRole("button", { name: "我的数据", exact: true });
  await data.click();
  const read = async () => (await call("localData", { preview: "storage", dir: null })) as Data;
  await expect.poll(async () => (await read()).files).toBeGreaterThan(0);
  await page.getByRole("button", { name: "管理 ›" }).click();
  await expect(page.getByRole("switch", { name: "自动更新" })).toBeChecked();
  await data.click();
  const clear = page.getByRole("button", { name: "清理…" });
  await clear.first().click();
  await page.getByRole("button", { name: "取消" }).click();
  expect((await read()).files).toBeGreaterThan(0);
  await clear.first().click();
  await page.getByRole("button", { name: "清理并暂停" }).click();
  await expect.poll(async () => (await read()).files).toBe(0);
  expect((await read()).sessions).toBeGreaterThan(0);
  await clear.last().click();
  await page.getByRole("button", { name: "清除并停止收集" }).click();
  await expect(page.getByText("已停止自动收集")).toBeVisible();
  expect((await read()).sessions).toBe(0);
  await page.reload();
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await data.click();
  await page.getByRole("button", { name: "重新开始收集" }).click();
  await expect.poll(async () => (await read()).sessions).toBeGreaterThan(0);
  expect((await read()).files).toBe(0);
});
