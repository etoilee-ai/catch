import { expect, type Page } from "@playwright/test";
import { backgroundArchiveStandIn } from "../e2e-engine/design/background-archive-native.ts";
import type { Shot } from "./screen-capture.ts";
import { openSettings } from "./screen-navigation.ts";
export const server = "design";

async function collector(page: Page) {
  await page.addInitScript(() => {
    let settings = {
      available: true,
      enabled: true,
      registered: true,
      problem: null as { kind: string; detail: string } | null,
    };
    (globalThis as unknown as { catchNativeStandIn: object }).catchNativeStandIn = {
      backgroundArchiveSettings: async () => settings,
      setBackgroundArchive: async (enabled: boolean) => {
        const mode = sessionStorage.getItem("collector-mode");
        if (mode === "pending") await new Promise(() => {});
        settings = {
          ...settings,
          enabled,
          registered: enabled,
          problem: mode === "failed" ? { kind: "failed", detail: "launchctl operation failed (5)" } : null,
        };
        return settings;
      },
    };
  });
}
const scenes: Shot[] = [
  {
    file: "extra-background-settings-open-failed.png",
    light: true,
    setup: (page) => backgroundArchiveStandIn(page, "requires_approval"),
    act: async (page) => {
      await openSettings(page);
      await page.evaluate(() => sessionStorage.setItem("login-items", "failed"));
      await page.getByRole("button", { name: /打开系统设置|Open System Settings/ }).click();
      await expect(page.getByText(/没能打开系统设置|Couldn.t open System Settings/)).toBeVisible();
    },
  },
  ...(["manage", "off", "recovery"] as const).map((mode): Shot => ({
    file: "extra-background-first-run-" + mode + ".png",
    light: true,
    start: "first-run",
    setup: (page) => backgroundArchiveStandIn(page, mode === "recovery" ? "read-failed" : "ready"),
    act: async (page) => {
      await page.getByRole("button", { name: /管理数据|Manage data|查看设置|View settings/ }).click();
      if (mode === "off") {
        const toggle = page.getByRole("switch", { name: /退出 Catch 后|After quitting|after you quit/i });
        await toggle.click();
        await expect(toggle).not.toBeChecked();
      }
    },
  })),
  {
    file: "extra-background-first-run-unknown.png",
    start: "first-run",
    light: true,
    setup: (page) => backgroundArchiveStandIn(page, "read-failed"),
    act: async (page) => {
      await page.getByText(/暂时无法确认后台收集状态|Background collection status is unknown/).waitFor();
    },
  },
  ...(
    [
      ["read-failed", /没能读取后台收集设置|Couldn.t read background collection settings/],
      ["requires_approval", /macOS 未授权|macOS is blocking/],
      ["not_loaded", /后台任务未加载|The background task isn.t loaded/],
      ["registration_outdated", /后台任务配置已过期|background task settings are out of date/],
      ["move_to_applications", /请将 Catch 移到|Move Catch to Applications/],
      ["failed", /后台任务设置失败|Couldn.t set up the background task/],
    ] as const
  ).map(([mode, message]): Shot => ({
    file: `extra-background-settings-${mode === "failed" ? "setup-failed" : mode.replaceAll("_", "-")}.png`,
    light: true,
    setup: (page) => backgroundArchiveStandIn(page, mode),
    act: async (page) => {
      await openSettings(page);
      await expect(page.getByText(message)).toBeVisible();
    },
  })),
  ...(["on", "info", "focus", "off", "failed", "pending"] as const).map((state): Shot => ({
    file: `extra-background-settings-${state}.png`,
    light: true,
    setup: collector,
    act: async (page) => {
      await openSettings(page);
      const toggle = page.getByRole("switch", { name: /退出 Catch 后|Collect new conversations/ });
      await toggle.waitFor();
      const info = page.getByRole("button", { name: /收集说明|About background collection/ });
      if (state === "info") await info.click();
      else if (state === "focus") {
        // After a pointer click, programmatic focus alone does not show the keyboard outline.
        await info.press("Tab");
        await expect(toggle).toBeFocused();
        await expect(toggle).toHaveCSS("outline-style", "solid");
      } else if (state !== "on") {
        await page.evaluate((mode) => sessionStorage.setItem("collector-mode", mode), state);
        await toggle.click();
        if (state === "pending") await expect(toggle).toBeDisabled();
        else await expect(toggle).not.toBeChecked();
      }
    },
  })),
  {
    file: "extra-background-first-run.png",
    light: true,
    start: "first-run",
    setup: collector,
    act: async (page) => {
      await page.getByText(/退出 Catch 后|After you quit Catch/).waitFor();
    },
  },
];

export const shots: Shot[] = scenes.flatMap((shot) => [
  shot,
  { ...shot, file: shot.file.replace("extra-", "extra-en-"), locale: "en-US" },
]);
