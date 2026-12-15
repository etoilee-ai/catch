import { openStreamingConversation } from "../e2e-engine/design/sample.ts";
import { breakFirstEntry, corrupt } from "../e2e-engine/support/corrupt.ts";
import type { Shot } from "./screen-capture.ts";

/** The design sample on the real engine; the browser corrupts one answer on its way to the page. */
export const server = "design";

export const shots: Shot[] = [
  {
    file: "extra-page-render-failed.png",
    setup: (page) => corrupt(page, "projectActivity", () => [null]),
    act: async (page) => {
      await page.getByText("这个页面显示失败", { exact: true }).waitFor();
    },
  },
  {
    file: "extra-conversation-render-failed.png",
    setup: (page) => corrupt(page, "chatHistory", breakFirstEntry),
    act: async (page) => {
      await openStreamingConversation(page);
      const failed = page.getByText("这条内容显示失败", { exact: true });
      await failed.waitFor();
      await failed.scrollIntoViewIfNeeded();
    },
  },
];
