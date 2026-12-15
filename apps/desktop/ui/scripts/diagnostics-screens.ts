import { diagnosticsStandIn } from "../e2e-engine/design/native-stand-in.ts";
import { isolatedCodex } from "../e2e-engine/design/sample.ts";
import type { Shot } from "./screen-capture.ts";
import { openSourceSettings } from "./screen-navigation.ts";

/** The design sample on the real engine, two of its Codex records isolated (`isolate` fault). */
export const server = "design";

/** The diagnostics a source with unreadable records offers, scrolled so its actions show. */
export const shots: Shot[] = [
  {
    file: "extra-settings-source-diagnostics.png",
    light: true,
    setup: (page) =>
      diagnosticsStandIn(page, { text: "claude-code: 9 files, 0 unreadable\ncodex: 6 files, 0 unreadable" }),
    act: async (page) => {
      await openSourceSettings(page);
      await page.getByRole("button", { name: "查看诊断信息" }).click();
      await page.locator(".diagnostics-content").waitFor();
    },
  },
  {
    file: "extra-settings-diagnostics.png",
    light: true,
    faults: isolatedCodex,
    // The desktop writes the diagnostics; the browser's native stand-in answers for it.
    setup: (page) =>
      diagnosticsStandIn(page, { text: "claude-code: 9 files, 0 unreadable\ncodex: 6 files, 2 unreadable" }),
    act: async (page) => {
      await openSourceSettings(page);
      await page.getByRole("button", { name: /个记录读不了/ }).click();
      await page.getByRole("button", { name: "查看诊断信息" }).click();
      await page.locator(".diagnostics-content").scrollIntoViewIfNeeded();
    },
  },
];
