import type { Page } from "@playwright/test";
import type { CliUpdateView, CliUpdateResult } from "../../src/api/chat-api";
import { streamingAgent } from "./sample.ts";

export const updateCommand =
  "'/opt/homebrew/bin/brew' 'update' '--force' && '/opt/homebrew/bin/brew' 'upgrade' '--cask' 'codex'";
export const standaloneUpdateCommand = "'/Users/example/.local/bin/codex' 'update'";
export const npmUpdateCommand = "npm install --global @openai/codex@latest";

/** Only installation IO is stood in; history, capability recovery after update, and resume use
 * the real engine and its scripted ACP agent. Rust tests exercise package-manager processes. */
export async function cliUpdateStandIn(
  page: Page,
  scenario:
    | "automatic"
    | "manual"
    | "unknown"
    | "active_chats"
    | "updating"
    | "pending"
    | "failed"
    | "plan_changed"
    | "unbound"
    | "unconfirmed"
    | "starting"
    | "reconnect" = "automatic",
  selectedCommand: CliUpdateView["commands"][number] = { method: "homebrew", command: updateCommand },
) {
  let updated = scenario === "reconnect";
  let updates = 0;
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const blocked = scenario === "active_chats" || scenario === "updating";
  const plan: CliUpdateView = {
    blocked: blocked ? scenario : null,
    plan_id: scenario === "unbound" ? null : "native-update-plan",
    automatic: scenario !== "manual" && scenario !== "unknown",
    reason: scenario === "unknown" ? "unknown_installation" : scenario === "manual" ? "custom_path" : null,
    commands: [
      ...(scenario === "unknown" ? [{ method: "npm" as const, command: npmUpdateCommand }] : []),
      selectedCommand,
    ],
  };
  await page.route("**/__engine/api/chatCheckCliUpdate", (route) =>
    route.fulfill({
      json: {
        ok: {
          ...plan,
          check: plan.automatic
            ? { current: updates ? "0.177.3" : "0.174.0", latest: "0.177.3", available: !updates }
            : undefined,
        },
      },
    }),
  );
  await page.route("**/__engine/api/chatCliUpdatePlan", (route) => route.fulfill({ json: { ok: plan } }));
  if (scenario === "reconnect")
    await page.route("**/__engine/api/chatOpen", (route) =>
      updated
        ? route.continue()
        : route.fulfill({
            json: {
              error: {
                kind: "chat_setup",
                reason: { code: "old_cli", agent: "Codex", version: "0.169.0", minimum: "0.173.0" },
              },
            },
          }),
    );
  await page.route("**/__engine/api/chatCapabilities", (route) =>
    updated
      ? route.continue()
      : route.fulfill({
          json: {
            ok: [
              {
                agent: streamingAgent,
                available: false,
                reason: null,
                setup_issue: "old_cli",
                setup_failure: { code: "old_cli", agent: "Codex", version: "0.169.0", minimum: "0.173.0" },
                shutdown: null,
              },
            ],
          },
        }),
  );
  await page.route("**/__engine/api/chatUpdateCli", async (route) => {
    updates++;
    if (scenario === "unconfirmed") {
      await route.fulfill({ json: { error: { kind: "shutdown", reason: "unconfirmed" } } });
      return;
    }
    if (scenario === "pending") await pending;
    if (scenario === "plan_changed") plan.plan_id = "replacement-native-update-plan";
    const result: CliUpdateResult =
      scenario === "plan_changed" && updates === 1
        ? { failure: "plan_changed", detail: null }
        : scenario === "failed"
          ? { failure: "failed", detail: "EACCES: permission denied" }
          : scenario === "starting"
            ? { failure: "starting", detail: null }
            : { failure: null, detail: null, version: "0.177.3" };
    updated = result.failure === null;
    await route.fulfill({ json: { ok: result } });
  });
  return {
    finish: release,
    clearBlocker: () => {
      plan.blocked = null;
    },
    updatedExternally: () => {
      updated = true;
    },
    downgradedExternally: () => {
      updated = false;
    },
    updates: () => updates,
  };
}
