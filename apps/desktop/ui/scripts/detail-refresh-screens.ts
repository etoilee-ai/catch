import type { Page } from "@playwright/test";
import type { DevServerClient } from "../e2e-engine/dev-server.ts";
import { openStreamingConversation } from "../e2e-engine/design/sample.ts";
import { continueHere, send } from "../e2e-engine/support/chat.ts";
import type { Shot } from "./screen-capture.ts";

/** The design fixture, read by the real engine; the turn is a stepped one of its scripted agent. */
export const server = "design";

type Engine = Pick<DevServerClient, "stepAgent" | "control">;

/** The test run of the stepped turn, as Codex's adapter reports a command and its output. */
const run = "detail-refresh-test";
export const outputs = {
  first: "2 个旧格式用例失败。",
  newer: "41 个测试通过，2 个和旧格式有关的用例待确认。",
  latest: "43 个测试通过。",
} as const;
const text = (output: string) => [{ type: "content", content: { type: "text", text: output } }];

/** A newer revision of the run's full output, as a later update of the same tool call. */
export const reviseOutput = (engine: Engine, output: string, end?: "end_turn") =>
  engine.stepAgent({
    updates: [
      { sessionUpdate: "tool_call_update", toolCallId: run, status: "failed", content: text(output) },
    ],
    end,
  });

/** The failed run of a turn still going in the streaming conversation, its full output expanded. */
export async function openDetailOutput(page: Page, engine: Engine, { held = false } = {}) {
  await openStreamingConversation(page);
  await continueHere(page);
  await send(page, "step");
  await engine.stepAgent({
    updates: [
      {
        sessionUpdate: "tool_call",
        toolCallId: run,
        title: "运行 npm test",
        kind: "execute",
        status: "in_progress",
        rawInput: { command: "npm test" },
      },
    ],
  });
  await reviseOutput(engine, outputs.first);
  const failed = failedRun(page);
  if (held) await engine.control({ method: "chatDetail", hold: true });
  await failed.getByRole("button", { name: "展开完整输出" }).click();
  if (!held) {
    // The full output is in once the read answered and its button went away.
    await failed.getByRole("button", { name: "展开完整输出" }).waitFor({ state: "detached" });
    await failed.locator(".message-text > pre").filter({ hasText: outputs.first }).waitFor();
  }
  return failed;
}

export const failedRun = (page: Page) =>
  page.locator("details.message-tool[data-failed]").filter({ hasText: "运行 npm test" }).last();

/** A shell whose clipboard refuses the first copy, rejecting as the desktop's does (`pluginFailure`). */
export const refuseFirstCopy = async (page: Page) => {
  await page.addInitScript(() => {
    let refused = false;
    (globalThis as unknown as { catchNativeStandIn: object }).catchNativeStandIn = {
      copyText: async () => {
        if (refused) return;
        refused = true;
        throw { kind: "failed", message: "clipboard unavailable", retryable: true };
      },
    };
  });
};

export const showPendingOutput = async (page: Page, engine: Engine) => {
  const failed = await openDetailOutput(page, engine, { held: true });
  await reviseOutput(engine, outputs.newer);
  // The newer revision's preview shows while the held read still waits.
  await failed.getByText(outputs.newer).waitFor();
  await failed.getByRole("status", { name: "正在读取输出" }).waitFor();
  await failed.getByRole("button", { name: "展开完整输出" }).waitFor();
};
export const showSupersededOutput = async (page: Page, engine: Engine) => {
  await showPendingOutput(page, engine);
  await engine.control({ method: "chatDetail" });
  await page.getByRole("alert").filter({ hasText: "输出已更新，请重试读取最新输出" }).waitFor();
};

/** Run with the clipboard refusing its first copy (`refuseFirstCopy`). */
export const showClipboardFailure = async (page: Page, engine: Engine) => {
  const failed = await openDetailOutput(page, engine);
  await failed.getByRole("button", { name: "复制（脱敏）" }).click();
  await failed.getByRole("alert").filter({ hasText: "复制失败" }).waitFor();
  await reviseOutput(engine, outputs.newer, "end_turn");
  await failed.locator(".message-text > pre").filter({ hasText: outputs.newer }).waitFor();
};

export const shots: Shot[] = [
  {
    file: "extra-conversation-clipboard-error.png",
    light: true,
    setup: refuseFirstCopy,
    act: showClipboardFailure,
  },
  { file: "extra-conversation-output-read-pending.png", light: true, act: showPendingOutput },
  { file: "extra-conversation-output-read-changed.png", light: true, act: showSupersededOutput },
  {
    file: "extra-conversation-output-outdated.png",
    light: true,
    act: async (page, engine) => {
      await openDetailOutput(page, engine);
      await reviseOutput(engine, outputs.newer);
      await page.getByText(/当前显示上次读取的输出/).waitFor();
    },
  },
];
