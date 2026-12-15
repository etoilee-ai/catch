import type { Page } from "@playwright/test";
import type { CliUpdateMethod, CliUpdateView } from "../../src/api";
import { openFromAllProjects } from "../support/chat.ts";

export const openClaudeConversation = (page: Page) => openFromAllProjects(page, /^主窗口改三栏/);

export const claudeCommands: Record<CliUpdateMethod, string> = {
  native: "'/Users/example/.local/bin/claude' 'update'",
  npm: "'/node/bin/npm' 'install' '--global' '--prefix' '/node' '@anthropic-ai/claude-code@latest'",
  homebrew:
    "'/opt/homebrew/bin/brew' 'update' '--force' && '/opt/homebrew/bin/brew' 'upgrade' '--cask' 'claude-code@latest'",
  winget:
    "& 'winget' 'upgrade' '--id' 'Anthropic.ClaudeCode' '--exact' '--source' 'winget' '--scope' 'machine'",
};

/** Only local installation IO is stood in. Capabilities, history and resume use the real engine. */
export async function claudeUpdateStandIn(
  page: Page,
  method: CliUpdateMethod = "native",
  scenario: "success" | "pending" | "failed" | "manual" = "success",
) {
  let updates = 0;
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const plan: CliUpdateView = {
    blocked: null,
    plan_id: "native-claude-update-plan",
    automatic: scenario !== "manual",
    reason: scenario === "manual" ? "requires_elevation" : null,
    commands: [{ method, command: claudeCommands[method] }],
  };
  await page.route("**/__engine/api/chatCheckCliUpdate", (route) =>
    route.fulfill({
      json: {
        ok: {
          ...plan,
          check: plan.automatic
            ? { current: updates ? "2.1.332" : "2.1.330", latest: "2.1.332", available: !updates }
            : undefined,
        },
      },
    }),
  );
  await page.route("**/__engine/api/chatCliUpdatePlan", (route) => route.fulfill({ json: { ok: plan } }));
  await page.route("**/__engine/api/chatUpdateCli", async (route) => {
    updates++;
    if (scenario === "pending") await pending;
    await route.fulfill({
      json: {
        ok:
          scenario === "failed"
            ? { failure: "failed", detail: "EACCES: permission denied" }
            : { failure: null, detail: null, version: "2.1.332" },
      },
    });
  });
  return { finish, updates: () => updates };
}

export async function requestClaudeUpdate(page: Page) {
  await page.getByRole("button", { name: "换个 Agent 接着做或复制上下文" }).click();
  await page.getByRole("menuitem", { name: "检查 Claude Code CLI 更新" }).click();
}
