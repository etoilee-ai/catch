import type { Shot } from "./screen-capture.ts";
import { updateStandIn } from "../e2e-engine/design/native-stand-in.ts";

export const server = "design";
export const shots: Shot[] = [false, true].map((failed) => ({
  file: failed ? "extra-settings-release-notes-link-failed.png" : "extra-settings-release-notes-links.png",
  light: true,
  act: async (page) => {
    await updateStandIn(page, false, failed);
    await page.reload();
    await page.getByRole("button", { name: /^设置(?:，有未读更新)?$/ }).click();
    const link = page.getByRole("link", { name: "查看完整变更" });
    await link.waitFor();
    await link.click();
    if (failed) await page.getByRole("alert").filter({ hasText: "没能打开链接" }).waitFor();
    else await page.waitForFunction(() => sessionStorage.getItem("opened-update-link") !== null);
    await link.focus();
  },
}));
