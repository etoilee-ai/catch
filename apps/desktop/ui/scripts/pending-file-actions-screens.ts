import { openConversation, titles } from "../e2e-engine/content/conversation.ts";
import type { Shot } from "./screen-capture.ts";

export const server = "content";
export const shots: Shot[] = ["pending", "failed"].map((state) => ({
  file: `extra-file-history-${state}.png`,
  light: true,
  prepare: async (engine) => {
    await engine.control(
      state === "pending"
        ? { method: "chatFileHistory", hold: true }
        : { method: "chatFileHistory", error: { kind: "store_busy" } },
    );
  },
  act: async (page) => {
    await openConversation(page, titles.references);
    await page.getByRole("radio", { name: "完整", exact: true }).click();
    await page.locator("details.message-tool > summary").first().click();
    await page
      .getByRole("button", { name: / 的文件操作$/ })
      .first()
      .click();
    await page.getByRole("menuitem", { name: "查看 Git 历史", exact: true }).press("Enter");
    if (state === "failed") await page.getByRole("alert").waitFor();
  },
}));
