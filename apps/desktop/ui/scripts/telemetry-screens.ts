import type { Page } from "@playwright/test";

import type { Shot } from "./screen-capture.ts";
import { openSettings } from "./screen-navigation.ts";

/** The design sample, read by the real engine; only the shell knows whether this build reports. */
export const server = "design";

/** A build that reports, both switches off unless explicitly enabled: the shell's answer, from its native stand-in. */
async function reportingBuild(page: Page, enabled = false) {
  await page.addInitScript((initial) => {
    let settings = { diagnostics: initial, usage: initial, diagnostic_id: null };
    (globalThis as unknown as { catchNativeStandIn: object }).catchNativeStandIn = {
      telemetrySettings: async () => settings,
      setTelemetry: async (stream: "diagnostics" | "usage", on: boolean) => {
        settings = { ...settings, [stream]: on };
        return settings;
      },
    };
  }, enabled);
}

/**
 * Anonymous reports (ADR-0009): 诊断与使用统计 in 设置 → 通用 in a build that reports and one that
 * never does (the stand-in's default), and the first-run note naming the reports that leave the
 * computer.
 */
export const shots: Shot[] = [
  {
    file: "extra-settings-general-telemetry.png",
    setup: (page) => reportingBuild(page),
    act: async (page) => {
      await openSettings(page);
      await page.getByRole("checkbox", { name: /上传错误诊断/ }).waitFor();
      await page.getByRole("heading", { name: "诊断与使用统计" }).scrollIntoViewIfNeeded();
    },
  },
  {
    file: "extra-settings-general-not-reporting.png",
    act: async (page) => {
      await openSettings(page);
      await page.getByText("这个版本的 Catch 不发送诊断和使用统计。").scrollIntoViewIfNeeded();
    },
  },
  {
    file: "extra-first-run-defaults.png",
    start: "first-run",
    setup: (page) => reportingBuild(page),
    act: async (page) => {
      await page.getByText(/不上传任何内容|对话和 Markdown 副本保存在本机/).waitFor();
    },
  },
  {
    file: "extra-first-run-reporting.png",
    start: "first-run",
    setup: (page) => reportingBuild(page, true),
    act: async (page) => {
      await page.getByText(/会发送匿名错误诊断和使用统计/).waitFor();
    },
  },
];
