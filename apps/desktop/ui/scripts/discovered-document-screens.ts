import type { Shot } from "./screen-capture.ts";
import { openPage } from "./screen-navigation.ts";

/** The content fixture, read by the real engine: documents a command wrote while it ran. */
export const server = "content";

export const shots: Shot[] = [false, true].map((preview) => ({
  file: `extra-discovered-document-${preview ? "preview" : "list"}.png`,
  light: true,
  act: async (page) => {
    await openPage("资料")(page);
    if (preview) {
      await page.getByRole("button", { name: "adapter-streaming.docx", exact: true }).click();
      await page.locator(".preview-doc").waitFor();
    }
  },
}));
