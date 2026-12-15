// Only macOS protects folders (crates/engine/src/folders.rs), so this runs in the WebKit job on
// macOS; on Linux the engine groups the Downloads as any other folder.
import { openStreamingConversation, previewSamples } from "./sample";
import { expect, startOver, test } from "./test";

test.skip(process.platform !== "darwin", "only macOS protects folders");

test("permission confirms intact worktrees while a pending conversation stays readable", async ({ page }) => {
  // The sample's seven conversations in the Downloads wait for the user to let Catch in there.
  await startOver({ start: "folders-unasked" });
  await page.goto("/");
  await openStreamingConversation(page);
  const rail = page.getByRole("navigation", { name: "页面" });
  await expect(rail.getByRole("button", { name: "待确认归属（7）" })).toBeVisible();
  await expect(page.getByText("2 个项目 · 15 个对话", { exact: true })).toBeVisible();
  const transcript = page.locator(".transcript");
  await expect(transcript).toBeVisible();
  await page.getByRole("button", { name: "允许访问下载", exact: true }).click();
  await expect(
    rail.getByRole("button", { name: previewSamples.playgroundProject, exact: true }),
  ).toBeVisible();
  await expect(rail.getByRole("button", { name: /^待确认归属/ })).toHaveCount(0);
  await expect(page.getByText("3 个项目 · 15 个对话", { exact: true })).toBeVisible();
  await expect(transcript).toBeVisible();
  await expect(page.locator(".tree-row[aria-current='true']")).toContainText("把 Codex 适配器改成流式读取");
  await expect(page.getByRole("button", { name: "允许访问下载", exact: true })).toHaveCount(0);
});
