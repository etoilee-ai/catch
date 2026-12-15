import { neverAnswers } from "../e2e-engine/design/native-stand-in.ts";
import type { Api } from "../src/api/api.ts";
import type { Shot } from "./screen-capture.ts";
import { openSourceSettings } from "./screen-navigation.ts";

export const server = "design";
export const platform = "darwin";
export const shots: Shot[] = ["home", "project", "settings"].flatMap((surface) =>
  ["pending", "failed"].map((state): Shot => ({
    file: `extra-folder-${surface}-settings-${state}.png`,
    light: true,
    ...(surface === "project"
      ? { faults: { unreadable: ["Downloads"] } }
      : {
          prepare: async (engine) => {
            await engine.setFaults({ unreadable: ["Downloads"] });
          },
        }),
    setup: async (page) => {
      if (state === "pending") await neverAnswers(page, ["openPrivacySettings"]);
      else
        await page.addInitScript(() => {
          (globalThis as unknown as { catchNativeStandIn: Partial<Api> }).catchNativeStandIn = {
            openPrivacySettings: async () => {
              throw new Error("System Settings could not be opened");
            },
          };
        });
    },
    act: async (page) => {
      if (surface === "project") {
        await page
          .getByRole("navigation", { name: "页面" })
          .getByRole("button", { name: /^待确认归属/ })
          .click();
      } else if (surface === "settings") {
        await openSourceSettings(page);
        await page.getByRole("list", { name: "受 macOS 保护的文件夹" }).scrollIntoViewIfNeeded();
      }
      const scope = surface === "settings" ? page.getByRole("list", { name: "受 macOS 保护的文件夹" }) : page;
      await scope
        .getByRole("button", { name: /^打开系统设置/ })
        .first()
        .press("Enter");
      if (state === "failed") await page.getByText(/没能打开系统设置/).waitFor();
    },
  })),
);
