import type { Page } from "@playwright/test";
import type { Api } from "../../src/api";

export type DiagnosticCopyState = "ready" | "pending" | "failed";
export const diagnosticText = "claude-code: 9 files, 0 unreadable\ncodex: 6 files, 2 unreadable";

/** Only diagnostic generation and clipboard IO are native stand-ins; reads use the real engine. */
export async function diagnosticsCopyStandIn(page: Page, state: DiagnosticCopyState = "ready") {
  await page.addInitScript(
    ({ initial, text: diagnostics }) => {
      sessionStorage.setItem("diagnostic-copy-state", initial);
      (globalThis as unknown as { catchNativeStandIn: Partial<Api> }).catchNativeStandIn = {
        diagnostics: async () => diagnostics,
        copyText: async (text) => {
          const current = sessionStorage.getItem("diagnostic-copy-state");
          if (current === "pending") await new Promise<void>(() => {});
          if (current === "failed") throw { kind: "failed", message: "clipboard locked" };
          sessionStorage.setItem("diagnostic-copied-text", text);
        },
      };
    },
    { initial: state, text: diagnosticText },
  );
}

export async function openDiagnosticCopy(page: Page, english = false) {
  await page.getByRole("button", { name: english ? "Settings" : "设置", exact: true }).click();
  await page
    .getByRole("button", { name: english ? "Sources and projects" : "来源与项目", exact: true })
    .click();
  await page.getByRole("button", { name: english ? /records can't be read/ : /个记录读不了/ }).click();
  await page
    .locator(".unreadable")
    .getByRole("button", { name: english ? "View diagnostics" : "查看诊断信息", exact: true })
    .click();
  const region = page.getByRole("region", { name: english ? "Diagnostics" : "诊断信息", exact: true });
  await region.locator(".diagnostics-text").waitFor();
  await region.scrollIntoViewIfNeeded();
  return region;
}
