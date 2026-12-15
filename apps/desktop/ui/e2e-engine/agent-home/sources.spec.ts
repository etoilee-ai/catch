// The sources in settings on the real engine: where each agent keeps its sessions and how many
// the adapters read come from the agent home the server synced (ADR-0013).
import { expect, test } from "@playwright/test";

const port = process.env.CATCH_ENGINE_HOME_PORT ?? "4181";

test("settings show each agent's session places and what was read from them", async ({ page, request }) => {
  expect((await request.post(`http://127.0.0.1:${port}/reset`)).status()).toBe(200);
  await page.goto("/");
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page.getByRole("button", { name: "来源与项目", exact: true }).click();

  const claude = page.getByRole("listitem").filter({ hasText: "Claude Code" });
  await expect(claude).toContainText("~/.claude/projects");
  await expect(claude).toContainText("2 个会话");
  const codex = page.getByRole("listitem").filter({ hasText: "Codex" });
  await expect(codex).toContainText("~/.codex/sessions");
  await expect(codex).toContainText("~/.codex/archived_sessions（这台电脑上没有）");
  await expect(codex).toContainText("2 个会话");
});
