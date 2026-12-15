import { expect } from "@playwright/test";
import { openStreamingConversation } from "../e2e-engine/design/sample.ts";
import type { Shot } from "./screen-capture.ts";

export const server = "design";

const setupProblems = [
  {
    name: "cli-launch",
    reason: { code: "cli_launch", path: "/test/bin/selected-cli", problem: "missing_runtime" },
    detail: "/test/bin/selected-cli",
    zh: "这个 CLI 缺少运行所需的 Node.js。请为它安装 Node.js，或按原安装方式修复后重试。",
    en: "This CLI needs a Node.js runtime that could not be found. Install Node.js for this CLI, or repair it using the original installation method, then try again.",
  },
  {
    name: "cli-verification",
    reason: {
      code: "cli_verification",
      detail: "DesktopDiagnostic { target: Native, stage: SignatureValidation, os_status: Some(-67061) }",
    },
    detail: "DesktopDiagnostic { target: Native, stage: SignatureValidation, os_status: Some(-67061) }",
    zh: "无法验证这个 CLI 的签名或位置。请检查安装状态后重试。",
    en: "This CLI’s signature or location could not be verified. Check its installation and try again.",
  },
] as const;

export const shots: Shot[] = [
  {
    file: "extra-recovery-details.png",
    light: true,
    prepare: (engine) =>
      engine.control({
        method: "chatOpen",
        error: { kind: "failed", message: "Connection closed", retryable: true },
      }),
    act: async (page) => {
      await openStreamingConversation(page);
      await page.getByRole("button", { name: "接着做", exact: true }).click();
      await expect(page.getByRole("button", { name: "重新连接", exact: true })).toBeVisible();
      await page.getByRole("button", { name: "详情", exact: true }).click();
      await expect(page.getByText("Connection closed", { exact: true })).toBeVisible();
    },
  },
  ...setupProblems.flatMap((problem) =>
    (["zh-CN", "en-US"] as const).flatMap((locale) =>
      (["collapsed", "details"] as const).map<Shot>((state) => {
        const english = locale === "en-US";
        return {
          file: `extra-${english ? "en-" : ""}${problem.name}-${state}.png`,
          locale,
          light: true,
          prepare: (engine) =>
            engine.control({
              method: "chatOpen",
              error: { kind: "chat_setup", reason: problem.reason },
            }),
          act: async (page) => {
            await page
              .getByRole("button", { name: english ? "All projects" : "全部项目", exact: true })
              .click();
            await page.getByRole("button", { name: /^把 Codex 适配器改成流式读取/ }).click();
            await page.getByRole("button", { name: english ? "Continue" : "接着做", exact: true }).click();
            await expect(page.getByText(english ? problem.en : problem.zh)).toBeVisible();
            await expect(page.getByText(problem.detail, { exact: true })).toHaveCount(0);
            if (state === "details")
              await page.getByRole("button", { name: english ? "Details" : "详情", exact: true }).click();
            await expect(page.getByText(problem.detail, { exact: true })).toHaveCount(
              state === "details" ? 1 : 0,
            );
            await page.mouse.move(0, 0);
          },
        };
      }),
    ),
  ),
];
