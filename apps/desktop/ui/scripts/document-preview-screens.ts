import type { Shot } from "./screen-capture.ts";
import { openPage } from "./screen-navigation.ts";

/** The content fixture, read by the real engine: documents a command wrote. */
export const server = "content";

const documents = {
  docx: "adapter-streaming.docx",
  xlsx: "adapter-streaming.xlsx",
  encrypted: "encrypted.pdf",
  scanned: "scanned.pdf",
  failed: "broken.docx",
};

export const shots: Shot[] = Object.entries(documents).map(([state, name]) => ({
  file: `extra-document-preview-${state}.png`,
  light: true,
  act: async (page) => {
    await openPage("资料")(page);
    await page.getByRole("button", { name, exact: true }).click();
    const pane = page.getByRole("region", { name: "资料预览" });
    await pane
      .locator(state === "docx" || state === "xlsx" ? ".preview-doc" : ".document-preview-card")
      .waitFor();
  },
}));
