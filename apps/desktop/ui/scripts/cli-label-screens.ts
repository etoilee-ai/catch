import { expect, type Page } from "@playwright/test";
import { claudeUpdateStandIn } from "../e2e-engine/design/claude-update-native.ts";
import { cliUpdateStandIn } from "../e2e-engine/design/cli-update-native.ts";
import { cliInstallStandIn } from "../e2e-engine/design/cli-install-native.ts";
import { streamingAgent } from "../e2e-engine/design/sample.ts";
import type { Shot } from "./screen-capture.ts";
import { emptyStore } from "./screen-prepare.ts";

export const server = "design";

const agents = [
  { name: "Claude Code", title: /^主窗口改三栏/, key: "claude", setup: claudeUpdateStandIn },
  { name: "Codex", title: /^把 Codex 适配器改成流式读取/, key: streamingAgent, setup: cliUpdateStandIn },
];

async function open(page: Page, title: RegExp, english: boolean) {
  await page.getByRole("button", { name: english ? "All projects" : "全部项目", exact: true }).click();
  await page.getByRole("button", { name: title }).click();
}

export const shots: Shot[] = (["zh-CN", "en-US"] as const).flatMap((locale) => {
  const english = locale === "en-US";
  const language = english ? "en" : "zh";
  const more = english ? "Continue with another agent or copy context" : "换个 Agent 接着做或复制上下文";
  return [
    ...agents.flatMap((agent) =>
      (["menu", "card", "updated", "current"] as const).map((state): Shot => ({
        file: `extra-cli-label-${language}-${agent.key}-${state}.png`,
        locale,
        light: true,
        setup: async (page) => {
          await agent.setup(page);
        },
        act: async (page) => {
          await open(page, agent.title, english);
          await page.getByRole("button", { name: more }).click();
          const label = english
            ? "Check for " + agent.name + " CLI updates"
            : "检查 " + agent.name + " CLI 更新";
          const item = page.getByRole("menuitem", { name: label, exact: true });
          await expect(item).toBeVisible();
          if (state === "menu") return;
          await item.click();
          const update = page.getByRole("button", {
            name: (english ? "Update " : "更新 ") + agent.name + " CLI",
            exact: true,
          });
          await expect(update).toBeVisible();
          if (state === "card") {
            await page.getByRole("button", { name: english ? "Cancel" : "取消", exact: true }).click();
            await expect(update).toHaveCount(0);
            await page.getByRole("button", { name: more }).click();
            await item.click();
            await expect(update).toBeVisible();
            return;
          }
          await update.click();
          await expect(page.getByText(english ? /CLI updated to/ : /CLI 已更新至/)).toBeVisible();
          if (state === "current") {
            await page.locator(".cli-release-result").getByRole("button").click();
            await page.getByRole("button", { name: more }).click();
            await item.click();
            await expect(page.getByText(english ? /CLI is up to date/ : /CLI 已是最新版本/)).toBeVisible();
          }
        },
      })),
    ),
    {
      file: `extra-cli-label-${language}-codex-outdated.png`,
      locale,
      light: true,
      setup: async (page) => {
        await cliUpdateStandIn(page);
      },
      act: async (page) => {
        await open(page, agents[1]!.title, english);
        await expect(
          page.getByRole("heading", {
            name: english ? "Update Codex CLI to continue" : "需要更新 Codex CLI",
            exact: true,
          }),
        ).toBeVisible();
      },
    },
    {
      file: `extra-cli-label-${language}-codex-missing.png`,
      locale,
      light: true,
      setup: async (page) => {
        await cliInstallStandIn(page);
      },
      act: async (page) => {
        await open(page, agents[1]!.title, english);
        await expect(
          page.getByRole("heading", {
            name: english ? "Install Codex CLI" : "需要安装 Codex CLI",
            exact: true,
          }),
        ).toBeVisible();
      },
    },
    {
      file: `extra-cli-label-${language}-install-options.png`,
      locale,
      light: true,
      prepare: async (engine) => {
        await emptyStore(engine);
      },
      setup: async (page) => {
        await page.route("**/__engine/api/chatCliInstallPlan", (route) => {
          const { agent } = route.request().postDataJSON() as { agent: string };
          return route.fulfill({
            json: {
              ok: {
                action: agent === streamingAgent ? "unsupported" : "ready",
                publisher: null,
                source: null,
                location: null,
                blocked: null,
                phase: null,
                operation: null,
                plan_id: null,
                detail: null,
              },
            },
          });
        });
      },
      act: async (page) => {
        await expect(
          page.getByRole("button", {
            name: english ? "Install Codex CLI" : "安装 Codex CLI",
            exact: true,
          }),
        ).toBeVisible();
        await expect(
          page.getByText(english ? "Claude Code CLI is installed" : "Claude Code CLI 已安装", {
            exact: true,
          }),
        ).toBeVisible();
      },
    },
  ];
});
