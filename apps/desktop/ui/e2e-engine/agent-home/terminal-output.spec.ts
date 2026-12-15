import { expect, test } from "@playwright/test";
import { connectClaude, port, send, transcript } from "./live";
import type { Api } from "../../src/api/api";

test("terminal reading and copying reuse the full output from the real chat", async ({ page, request }) => {
  expect((await request.post(`http://127.0.0.1:${port}/reset`)).status()).toBe(200);
  await page.addInitScript(() => {
    const browser = globalThis as unknown as { copied: string[]; catchNativeStandIn: Partial<Api> };
    browser.copied = [];
    browser.catchNativeStandIn = {
      copyText: async (text) => {
        browser.copied.push(text);
      },
    };
  });
  const reads: string[] = [];
  page.on("request", (sent) => {
    if (sent.url().endsWith("/__engine/api/chatDetail")) reads.push(sent.postData() ?? "");
  });
  await connectClaude(page);
  await send(page, "run the build");
  const command = transcript(page)
    .getByRole("group")
    .filter({ hasText: /^运行命令 .* 失败/ })
    .last();
  await expect(command.getByRole("status").filter({ hasText: "退出码 7" })).toBeVisible();
  await command.getByRole("button", { name: "展开完整输出" }).click();
  const output = command.locator(".message-text > pre");
  await expect(output).toHaveText("QA-ERROR\n");
  const raw = command.locator(".tool-diagnostics");
  await expect(raw).not.toHaveAttribute("open");
  await command.getByRole("button", { name: "复制（脱敏）", exact: true }).click();
  const summary = raw.locator("summary");
  await summary.focus();
  await summary.press("Enter");
  await expect(summary).toBeFocused();
  const rawText = 'QA-ERROR\n\n\n{"exit_code":7,"signal":null}';
  await expect(raw.locator("pre")).toHaveText(rawText);
  await raw.getByRole("button", { name: "复制原始诊断（脱敏）" }).click();
  await expect
    .poll(() => page.evaluate(() => (globalThis as unknown as { copied: string[] }).copied))
    .toEqual(["QA-ERROR\n", rawText]);
  expect(reads).toHaveLength(1);
  await summary.press("Enter");
  await expect(raw).not.toHaveAttribute("open");
  await expect(raw.locator("pre")).toHaveCount(0);
  await expect(output).toHaveText("QA-ERROR\n");
});
