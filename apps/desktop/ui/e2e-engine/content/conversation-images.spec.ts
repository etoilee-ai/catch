// Pictures in a conversation as the Claude Code adapter reads them: a pasted screenshot on the
// user's message, pictures read by parallel calls, an image-only message, and the archive's copy
// without the image bytes once the agent's file cannot be read.
import { continueHere, files, openConversation, titles } from "./conversation";
import { control, expect, setFaults, test } from "./test";

/** A pasted picture is named for what it is; Claude Code records no caption. */
const screenshot = /^查看原图：/;

test("keeps parallel tool images inside their collapsed calls before and after continuing", async ({
  page,
}) => {
  await openConversation(page, titles.pictures);
  for (const live of [false, true]) {
    if (live) await continueHere(page);
    for (const mode of ["完整", "精简"]) {
      await page.getByRole("radio", { name: mode, exact: true }).click();
      await expect(page.getByRole("button", { name: /^查看原图：/ })).toHaveCount(0);
      if (mode === "精简") await page.getByText("工作过程", { exact: true }).click();
      await expect(page.getByRole("button", { name: /^查看原图：/ })).toHaveCount(0);
      for (const file of ["all-projects-conversation.png", "home.png"]) {
        const label = page.locator("summary").getByText(`读取文件 · ${file}`, { exact: true });
        await label.click();
        const call = label.locator("..").locator("..");
        const thumbnail = call.getByRole("button", { name: `查看原图：读取文件 · ${file}`, exact: true });
        await expect(thumbnail).toBeVisible();
        const bounds = (await thumbnail.boundingBox())!;
        expect(bounds.width).toBeLessThanOrEqual(120);
        expect(bounds.height).toBeLessThanOrEqual(74);
        await thumbnail.click();
        const viewer = page.getByRole("dialog", { name: `图片预览：读取文件 · ${file}`, exact: true });
        const image = viewer.getByRole("img", { name: `读取文件 · ${file}`, exact: true });
        await expect(image).toBeVisible();
        await expect
          .poll(() =>
            image.evaluate((element) => ("naturalWidth" in element ? Number(element.naturalWidth) : 0)),
          )
          .toBeGreaterThan(0);
        await page.keyboard.press("Escape");
        await expect(viewer).not.toBeVisible();
        await expect(thumbnail).toBeFocused();
        await label.click();
        await expect(page.getByRole("button", { name: /^查看原图：/ })).toHaveCount(0);
      }
      if (mode === "精简") await page.getByText("工作过程", { exact: true }).click();
    }
    await page.getByRole("radio", { name: "只看我说的", exact: true }).click();
    await expect(page.getByRole("button", { name: /^查看原图：/ })).toHaveCount(0);
    await page.getByRole("radio", { name: "精简", exact: true }).click();
  }
});

test("opens tool thumbnails only on expansion and closes the original back to the thumbnail", async ({
  page,
}) => {
  await openConversation(page, titles.pictures);
  const thumbnail = page.getByRole("button", { name: "查看原图：读取文件 · home.png" });
  await expect(thumbnail).toHaveCount(0);
  await page.getByText("工作过程", { exact: true }).click();
  await expect(thumbnail).toHaveCount(0);
  const label = page.locator("summary").getByText("读取文件 · home.png", { exact: true });
  await label.click();
  await expect(thumbnail).toBeVisible();
  await thumbnail.click();
  const viewer = page.getByRole("dialog", { name: "图片预览：读取文件 · home.png" });
  await expect(viewer.getByRole("img", { name: "读取文件 · home.png" })).toBeVisible();
  await viewer.getByRole("button", { name: "关闭图片", exact: true }).click();
  await expect(viewer).not.toBeVisible();
  await expect(thumbnail).toBeFocused();
  await label.click();
  await expect(thumbnail).toHaveCount(0);
});

test("shows the image on its user's message and restores focus after viewing it", async ({ page }) => {
  await openConversation(page, titles.pasted);
  await page.getByRole("radio", { name: "只看我说的" }).click();
  const message = page.getByRole("article").filter({ hasText: "方案可以，旧格式那段先不动" });
  const thumbnail = message.getByRole("button", { name: screenshot });
  await expect(thumbnail).toBeVisible();
  const thumbnailWidth = (await thumbnail.boundingBox())!.width;
  await thumbnail.focus();
  await thumbnail.press("Enter");
  const viewer = page.getByRole("dialog", { name: /^图片预览：/ });
  const image = viewer.getByRole("img");
  await expect(image).toBeVisible();
  await expect
    .poll(() => image.evaluate((element) => ("naturalWidth" in element ? Number(element.naturalWidth) : 0)))
    .toBeGreaterThan(0);
  expect((await image.boundingBox())?.width).toBeGreaterThan(thumbnailWidth);
  await page.keyboard.press("Escape");
  await expect(viewer).not.toBeVisible();
  await expect(thumbnail).toBeFocused();
});

test("titles an image-only conversation and shows an archive without image bytes", async ({ page }) => {
  await openConversation(page, "图片消息");
  await expect(page.getByRole("button", { name: screenshot })).toBeVisible();

  // The agent's file is refused once read: its history comes from the archive, which keeps no
  // image bytes.
  await setFaults({ unreadable: [files.pasted] });
  await openConversation(page, titles.pasted);
  await expect(page.getByText("原始图片不可用")).toBeVisible();
  await expect(page.getByRole("button", { name: screenshot })).toHaveCount(0);
});

test("reports original read failures and refreshes history before retrying", async ({ page }) => {
  await openConversation(page, titles.pasted);
  const thumbnail = page.getByRole("button", { name: screenshot });
  await expect(thumbnail).toBeVisible();
  await control({
    method: "chatHistoryDetail",
    error: { kind: "history", reason: { code: "output_changed" } },
  });
  await thumbnail.click();
  const viewer = page.getByRole("dialog", { name: /^图片预览：/ });
  await expect(viewer.getByText(/图片读取失败/)).toBeVisible();
  await expect(viewer.getByRole("img")).toBeVisible();
  await control({ method: "chatHistoryDetail" });
  await viewer.getByRole("button", { name: "刷新历史记录" }).click();
  await expect(viewer.getByText(/图片读取失败/)).toHaveCount(0);
  await expect
    .poll(() =>
      viewer.getByRole("img").evaluate((image) => ("naturalWidth" in image ? Number(image.naturalWidth) : 0)),
    )
    .toBeGreaterThan(480);
  await page.keyboard.press("Escape");
  await expect(viewer.locator("img")).toHaveCount(0);
  await expect(thumbnail).toBeFocused();
});
