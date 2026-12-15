import { backgroundArchiveStandIn } from "./background-archive-native";
import type { Page } from "@playwright/test";
import { diagnosticsStandIn, quitStandIn, updateStandIn } from "./native-stand-in";
import { diagnosticsCopyStandIn, openDiagnosticCopy } from "./diagnostics-copy-native";
import { codexFiles, isolatedCodex, openStreamingConversation } from "./sample";
import { settled } from "../support/settle";
import { control, controlAgent, expect, setFaults, startOver, test, type Faults } from "./test";

/**
 * The failing system's own words (an OS, SQLite, Git or agent error) never stand in a sentence the
 * user reads: they wait behind 「详情」. Each failure that carries such words is made on the real
 * engine here, and nothing outside the 「详情」 block may show them.
 */
const systemWords = [
  /os error \d+/i,
  /permission denied/i,
  /too many open files/i,
  /database (disk image|is locked)/i,
  /no such table/i,
  /disk (is )?full/i,
  /catch-dev-server isolates/i,
  /thread_active_writer/,
  /authentication required/i,
  /connection closed/i,
  /BACKEND_EXIT_UNCONFIRMED/,
  /SignatureValidation|os_status/,
];

async function openSourceSettings(page: Page) {
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page.getByRole("button", { name: "来源与项目", exact: true }).click();
  await settled(page);
  await page.getByRole("button", { name: /个记录读不了/ }).click();
}

async function continueConversation(page: Page) {
  await openStreamingConversation(page);
  await page.getByRole("button", { name: "接着做", exact: true }).click();
}

const scenarios: {
  name: string;
  /** The faults the store starts over with, and whether the user has not entered Catch yet. */
  faults?: Faults;
  firstRun?: boolean;
  /** What the engine, the scripted agent or the native shell does before the page opens. */
  arrange?: (page: Page) => Promise<unknown>;
  /** What the user does to reach the failure. */
  open?: (page: Page) => Promise<void>;
  /** A text that shows the failure is on screen. */
  ready: string | RegExp;
  /** The system's words that 「详情」 holds. */
  detail?: string;
}[] = [
  {
    name: "artifact contents search",
    arrange: () =>
      control({
        method: "searchArtifacts",
        error: { kind: "failed", message: "Permission denied (os error 13)", retryable: true },
      }),
    open: async (page) => {
      await page
        .getByRole("navigation", { name: "页面" })
        .getByRole("button", { name: "资料", exact: true })
        .click();
      await page.getByRole("searchbox", { name: "搜索资料" }).fill("目标用户");
    },
    ready: "无法搜索资料",
    detail: "Permission denied (os error 13)",
  },
  ...(["load", "copy"] as const).map((step) => ({
    name: `Reuse example project folders on ${step}`,
    arrange: async () => {
      await startOver({ start: "markdown-library" });
    },
    open: async (page: Page) => {
      await page.getByRole("button", { name: "设置", exact: true }).click();
      await page.getByRole("button", { name: "会话复用", exact: true }).click();
      const show = page.getByRole("button", { name: "查看使用示例" });
      const copies = page.getByRole("button", { name: /^复制提问/ });
      if (step === "copy") {
        await show.click();
        await expect(copies).toHaveCount(3);
      }
      await control({
        method: "libraryFolders",
        error: { kind: "failed", message: "Permission denied (os error 13)", retryable: true },
      });
      await (step === "copy" ? copies.first() : show).click();
      await expect(copies).toHaveCount(0);
      await expect(
        page.getByRole("region", { name: "使用示例" }).getByRole("button", { name: "重试" }),
      ).toBeVisible();
    },
    ready: /无法读取项目目录/,
    detail: "Permission denied (os error 13)",
  })),
  ...["libraryFolders", "libraryDocuments", "libraryBody"].map((method) => ({
    name: `Markdown ${method} automatic update failure`,
    arrange: async () => {
      await startOver({ start: "markdown-library" });
    },
    open: async (page: Page) => {
      await openStreamingConversation(page);
      await page.getByRole("button", { name: "阅读会话库" }).click();
      await expect(page.locator(".library-leaf[aria-current]")).toBeVisible();
      await expect(page.locator(".library-author").first()).toBeVisible();
      await control({
        method,
        error: { kind: "failed", message: "Permission denied (os error 13)", retryable: true },
      });
    },
    ready: "自动更新失败，仍显示上次读取的内容",
    detail: "Permission denied (os error 13)",
  })),
  {
    name: "Markdown automatic-update setting failure",
    arrange: async () => {
      await startOver({ start: "markdown-library" });
      await control({
        method: "setMarkdownGeneration",
        error: { kind: "failed", message: "Permission denied (os error 13)", retryable: true },
      });
    },
    open: async (page) => {
      await page.getByRole("button", { name: "设置", exact: true }).click();
      await page.getByRole("button", { name: "会话复用", exact: true }).click();
      await page.getByRole("switch", { name: "自动更新" }).click();
    },
    ready: /无法更改自动更新设置/,
    detail: "Permission denied (os error 13)",
  },
  {
    name: "project Markdown lookup failure",
    arrange: async () => {
      await startOver({ start: "markdown-library" });
      await control({
        method: "libraryConversation",
        error: { kind: "failed", message: "Permission denied (os error 13)", retryable: true },
      });
    },
    open: async (page) => {
      await page
        .getByRole("navigation", { name: "页面" })
        .getByRole("button", { name: "catch-playground", exact: true })
        .click();
      await page.getByRole("button", { name: /^把 Codex 适配器改成流式读取/ }).click();
      await page.getByRole("button", { name: "阅读会话库" }).click();
    },
    ready: /没能读取当前会话的 Markdown 文件/,
    detail: "Permission denied (os error 13)",
  },
  {
    name: "conversation Markdown lookup failure",
    arrange: async () => {
      await startOver({ start: "markdown-library" });
      await control({
        method: "libraryConversation",
        error: { kind: "failed", message: "Permission denied (os error 13)", retryable: true },
      });
    },
    open: async (page) => {
      await openStreamingConversation(page);
      await page.getByRole("button", { name: "阅读会话库" }).click();
    },
    ready: /没能读取当前会话的 Markdown 文件/,
    detail: "Permission denied (os error 13)",
  },
  {
    name: "background login items pane unavailable",
    arrange: (page) => backgroundArchiveStandIn(page, "requires_approval"),
    open: async (page) => {
      await page.evaluate(() => sessionStorage.setItem("login-items", "failed"));
      await page.getByRole("button", { name: "设置", exact: true }).click();
      await page.getByRole("button", { name: "打开系统设置" }).click();
    },
    ready: /没能打开系统设置/,
    detail: "Permission denied (os error 13)",
  },
  {
    name: "background task setup failure",
    arrange: (page) => backgroundArchiveStandIn(page, "failed"),
    open: async (page) => {
      await page.getByRole("button", { name: "设置", exact: true }).click();
    },
    ready: /后台任务设置失败/,
    detail: "Permission denied (os error 13)",
  },
  {
    name: "background preference read failure",
    arrange: (page) => backgroundArchiveStandIn(page, "read-failed"),
    open: async (page) => {
      await page.getByRole("button", { name: "设置", exact: true }).click();
    },
    ready: "没能读取后台收集设置",
    detail: "Permission denied (os error 13)",
  },
  {
    name: "first screen with a refused source",
    faults: { unreadable: [".codex/sessions"] },
    firstRun: true,
    ready: "部分来源未读到",
    detail: "Permission denied (os error 13)",
  },
  {
    name: "settings with a refused source",
    faults: { unreadable: [codexFiles.nginx, codexFiles.timezone] },
    open: openSourceSettings,
    ready: /个记录读不了$/,
    detail: "Permission denied (os error 13)",
  },
  {
    name: "history source permission denied",
    // Read once, the conversation's file is refused before its history is opened.
    arrange: () => setFaults({ unreadable: [codexFiles.streaming] }),
    open: openStreamingConversation,
    ready: /读取原始记录的权限不足/,
    detail: "Permission denied (os error 13)",
  },
  {
    name: "settings with isolated files",
    faults: isolatedCodex,
    open: openSourceSettings,
    ready: /个记录读不了$/,
  },
  {
    name: "diagnostics that cannot be written",
    faults: isolatedCodex,
    arrange: (page) => diagnosticsStandIn(page, "failed"),
    open: async (page) => {
      await openSourceSettings(page);
      await page.getByRole("button", { name: "查看诊断信息", exact: true }).click();
    },
    ready: "这次操作未能完成。请重试。",
    detail: "disk full",
  },
  {
    name: "diagnostics clipboard failure",
    faults: isolatedCodex,
    arrange: (page) => diagnosticsCopyStandIn(page, "failed"),
    open: async (page) => {
      const region = await openDiagnosticCopy(page);
      await region.getByRole("button", { name: "复制诊断信息", exact: true }).click();
    },
    ready: /没能复制。请重试。/,
    detail: "clipboard locked",
  },
  {
    name: "live updates paused",
    faults: { watch: "start" },
    ready: /实时更新已暂停/,
    detail: "too many open files (os error 24)",
  },
  {
    name: "live updates paused for one directory",
    faults: { watch: "path" },
    ready: /部分目录的实时更新已暂停/,
    detail: "too many open files (os error 24)",
  },
  {
    name: "sync blocked",
    faults: { sync: "blocked" },
    ready: "暂时无法同步会话",
    detail: "no such table: idx.prompt_choice_alias",
  },
  {
    name: "sync stopped by a full disk",
    faults: { sync: "disk_full" },
    ready: /存放 Catch 数据的磁盘已满/,
    detail: "Error code 13: database or disk is full",
  },
  { name: "damaged archive", faults: { sync: "damaged" }, ready: "Catch 的数据文件损坏了" },
  { name: "damaged archive to repair", faults: { sync: "repair" }, ready: "Catch 的数据文件损坏了" },
  {
    name: "settings unreadable at startup",
    arrange: () =>
      control({
        method: "firstRunDone",
        error: { kind: "store", reason: { code: "busy" }, retryable: true },
      }),
    ready: /读不到本机设置/,
  },
  {
    name: "conversation open elsewhere",
    arrange: () => controlAgent({ open: "occupied" }),
    open: continueConversation,
    ready: "这条对话已在别处打开",
    detail: 'Invalid request: { "reason": "thread_active_writer" }',
  },
  {
    name: "agent needs a login",
    arrange: () => controlAgent({ open: "login_required" }),
    open: continueConversation,
    // The composer's own hint names the login too, so wait for the card that says one is needed.
    ready: /需要登录/,
    detail: "Authentication required",
  },
  {
    name: "agent startup protocol rejected",
    arrange: () => controlAgent({ open: "protocol_error" }),
    open: continueConversation,
    ready: "Agent 返回了通信协议错误。请更新 Agent CLI 和 Catch 后重试。",
    detail: "Invalid params",
  },
  {
    name: "CLI launch runtime missing",
    arrange: () =>
      control({
        method: "chatOpen",
        error: {
          kind: "chat_setup",
          reason: { code: "cli_launch", path: "/test/bin/selected-cli", problem: "missing_runtime" },
        },
      }),
    open: continueConversation,
    ready: "这个 CLI 缺少运行所需的 Node.js。请为它安装 Node.js，或按原安装方式修复后重试。",
    detail: "/test/bin/selected-cli",
  },
  {
    name: "CLI desktop verification",
    arrange: () =>
      control({
        method: "chatOpen",
        error: {
          kind: "chat_setup",
          reason: {
            code: "cli_verification",
            detail:
              "DesktopDiagnostic { target: Native, stage: SignatureValidation, os_status: Some(-67061) }",
          },
        },
      }),
    open: continueConversation,
    ready: "无法验证这个 CLI 的签名或位置。请检查安装状态后重试。",
    detail: "DesktopDiagnostic { target: Native, stage: SignatureValidation, os_status: Some(-67061) }",
  },
  {
    name: "connection lost",
    open: async (page) => {
      await continueConversation(page);
      await page.getByRole("textbox", { name: "给 Agent 的消息" }).fill("crash now");
      await page.getByRole("button", { name: "发送", exact: true }).click();
    },
    ready: "重新连接",
  },
  {
    name: "quit that cannot confirm the background stopped",
    arrange: (page) => quitStandIn(page, 1, { failure: true }),
    open: (page) => page.getByRole("button", { name: "继续关闭" }).click(),
    ready: "重试",
    detail: "BACKEND_EXIT_UNCONFIRMED",
  },
  {
    name: "update that cannot confirm the background stopped",
    arrange: (page) => updateStandIn(page, true),
    open: async (page) => {
      await page.getByRole("button", { name: "设置，有未读更新" }).click();
      await page.getByRole("button", { name: "重启更新" }).click();
    },
    ready: /尚未安装更新/,
    detail: "BACKEND_EXIT_UNCONFIRMED",
  },
];

type Labelled = { closest(selector: string): unknown; getAttribute(name: string): string | null };

/** Visible text and labels outside 「详情」's block, where the system's words may not appear. */
async function textOutsideDetails(page: Page): Promise<string> {
  let text = await page.locator("body").innerText();
  for (const block of await page.locator(".details-block").allInnerTexts()) text = text.replace(block, "");
  const labels = await page
    .locator("[title], [aria-label], [aria-description]")
    .evaluateAll((elements) =>
      (elements as unknown as Labelled[])
        .filter((element) => !element.closest(".details-block"))
        .flatMap((element) =>
          ["title", "aria-label", "aria-description"].map((name) => element.getAttribute(name)),
        ),
    );
  return [text, ...labels.filter((label) => label !== null)].join("\n");
}

async function expectNoSystemWords(page: Page, detail: string | undefined) {
  const shown = await textOutsideDetails(page);
  for (const words of systemWords) expect(shown, `${words} outside 「详情」`).not.toMatch(words);
  if (detail) expect(shown, `"${detail}" outside 「详情」`).not.toContain(detail);
}

for (const scenario of scenarios) {
  test(`${scenario.name}: the system's words stay behind 「详情」`, async ({ page }) => {
    if (scenario.faults || scenario.firstRun)
      await startOver({ faults: scenario.faults, start: scenario.firstRun ? "first-run" : undefined });
    await scenario.arrange?.(page);
    await page.goto("/");
    await scenario.open?.(page);
    await expect(page.getByText(scenario.ready).first()).toBeVisible();
    await expectNoSystemWords(page, scenario.detail);

    // Opened, the words show in the block below the sentence and nowhere else.
    for (const toggle of await page.locator(".details-toggle").all()) {
      if ((await toggle.getAttribute("aria-expanded")) === "false" && (await toggle.isVisible())) {
        await toggle.click();
      }
    }
    await expectNoSystemWords(page, scenario.detail);
    if (scenario.detail) {
      await expect(page.locator(".details-block").getByText(scenario.detail).first()).toBeVisible();
    }
  });
}
