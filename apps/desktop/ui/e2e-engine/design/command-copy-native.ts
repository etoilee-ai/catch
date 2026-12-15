import type { Page } from "@playwright/test";
import type { Api } from "../../src/api";
import { cliUpdateStandIn } from "./cli-update-native.ts";

/** Clipboard IO is native; the conversation and recovery state still come from the real engine. */
export async function commandCopyStandIn(page: Page, state = "ready") {
  await cliUpdateStandIn(page, "unknown");
  await page.addInitScript((initial) => {
    sessionStorage.setItem("command-copy-state", initial);
    const host = globalThis as unknown as { catchNativeStandIn: Partial<Api> };
    host.catchNativeStandIn = {
      copyText: async (text) => {
        const current = sessionStorage.getItem("command-copy-state");
        if (current === "failed") throw new Error("clipboard unavailable");
        if (current === "pending") await new Promise<void>(() => {});
        sessionStorage.setItem("copied-cli-command", text);
      },
    };
  }, state);
}
