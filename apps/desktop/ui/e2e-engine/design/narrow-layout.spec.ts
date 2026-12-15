import { expectVerticallyAligned } from "../support/alignment";
import { previewSamples } from "./sample";
import { designNow, expect, test } from "./test";

test.use({ locale: "en-US", timezoneId: "Asia/Shanghai" });

test("keeps the English recent timestamp aligned in the timeline and beside a conversation", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1100, height: 720 });
  await page.clock.install({ time: designNow });
  await page.goto("/");
  await page.getByRole("button", { name: previewSamples.playgroundProject, exact: true }).click();
  const conversation = page.getByRole("button", { name: /^把 Codex 适配器改成流式读取/ });
  await expect(conversation).toBeVisible();
  await page.clock.fastForward(39 * 60_000);
  const stamp = page.getByText("57 minutes ago", { exact: true });
  const recentColumn = page.locator(".tree-head .tree-recent");

  for (const state of ["timeline", "conversation"]) {
    if (state === "conversation") await conversation.click();
    await expect(stamp).toBeVisible();
    const space = await stamp.evaluate((element) => {
      const recent = element as unknown as { clientWidth: number; scrollWidth: number };
      return [recent.clientWidth, recent.scrollWidth];
    });
    expect(space[1]).toBe(space[0]);
    const header = (await recentColumn.boundingBox())!;
    const time = (await stamp.boundingBox())!;
    expect(time.x).toBeCloseTo(header.x, 0);
    expect(time.width).toBeCloseTo(header.width, 0);
  }
});

test("keeps the project names, counts and recent activity visible on the narrow home page", async ({
  page,
}) => {
  await page.setViewportSize({ width: 720, height: 480 });
  await page.goto("/");
  const row = page.getByRole("main").getByRole("button", { name: /^catch-playground/ });
  const name = row.getByText(previewSamples.playgroundProject, { exact: true });
  const chart = row.getByRole("img");
  const last = row.locator(".home-last");
  await expect(name).toBeInViewport({ ratio: 1 });
  await expect.poll(async () => (await name.boundingBox())?.width ?? 0).toBeGreaterThan(80);
  for (const count of await row.locator(".home-count").all()) {
    await expect(count).toBeInViewport({ ratio: 1 });
  }
  await expect(last).toBeInViewport({ ratio: 1 });
  // The activity summary can wrap and move the whole row between measurements.
  await expect
    .poll(async () => {
      const [plot, label] = await Promise.all([chart.boundingBox(), name.boundingBox()]);
      return plot && label ? plot.y - label.y : 0;
    })
    .toBeGreaterThan(0);
  await row.click();
  await expect(page.getByRole("heading", { name: previewSamples.playgroundProject })).toBeVisible();
});

test("gives the narrow conversation title and navigation their own row", async ({ page }) => {
  await page.setViewportSize({ width: 720, height: 480 });
  await page.goto("/");
  await page.getByRole("button", { name: "All projects", exact: true }).click();
  const conversation = page.getByRole("button", { name: /^把 Codex 适配器改成流式读取/ });
  await conversation.click();
  const title = page.locator(".conversation-context strong");
  const close = page.getByRole("button", { name: "Close, back to the timeline" });
  const list = page.getByRole("button", { name: "Conversations", exact: true });
  const mode = page.getByRole("radio", { name: "Only what I said" });
  const titleBox = (await title.boundingBox())!;
  const listBox = (await list.boundingBox())!;
  const closeBox = (await close.boundingBox())!;
  const headerBox = (await page.locator(".conversation-header").boundingBox())!;
  expect(headerBox.x + headerBox.width - closeBox.x - closeBox.width).toBeLessThan(24);
  expect(titleBox.width).toBeGreaterThan(200);
  expect(listBox.x + listBox.width).toBeLessThanOrEqual(titleBox.x);
  await expect(list).toHaveAttribute("data-variant", "ghost");
  await expect(page.locator(".conversation-header > *").first()).toHaveAttribute(
    "data-conversation-list-action",
    "",
  );
  expect(closeBox.y).toBeLessThan(titleBox.y + titleBox.height);
  expect(closeBox.x).toBeGreaterThan(listBox.x);
  expect((await mode.boundingBox())!.y).toBeGreaterThan(listBox.y + listBox.height);
  await list.press("Enter");
  await expect(conversation).toBeVisible();
  await page.getByRole("button", { name: "Back to conversation", exact: true }).click();
  await close.click();
  await expect(page.locator(".tree-head .tree-timeline")).toBeVisible();

  await page.setViewportSize({ width: 1100, height: 720 });
  await conversation.click();
  await expect(list).toBeHidden();
  await expect(close).toBeInViewport({ ratio: 1 });
  const splitClose = (await close.boundingBox())!;
  const header = (await page.locator(".conversation-header").boundingBox())!;
  await expectVerticallyAligned(page.locator(".conversation-focus-action button"), close);
  expect(header.x + header.width - splitClose.x - splitClose.width).toBeLessThan(24);
});

test("keeps the project and agent below an artifact title at the minimum width", async ({ page }) => {
  await page.setViewportSize({ width: 720, height: 480 });
  await page.goto("/");
  await page.getByRole("button", { name: "Artifacts", exact: true }).click();
  const row = page.locator(".artifact-row").filter({ hasText: "issues.csv" });
  const file = row.getByRole("button", { name: "issues.csv" });
  const agent = row.getByText("Claude Code", { exact: true });
  const project = row.locator(".artifact-project-name");
  await expect(agent).toBeVisible();
  expect((await agent.boundingBox())!.y).toBeGreaterThan((await file.boundingBox())!.y);
  expect((await project.boundingBox())!.y).toBeCloseTo((await agent.boundingBox())!.y, 0);
  const width = await agent.evaluate((element) => {
    const label = element as unknown as { clientWidth: number; scrollWidth: number };
    return [label.clientWidth, label.scrollWidth];
  });
  expect(width[1]).toBe(width[0]);
  await file.click();
  await expect(
    page.locator(".preview-header").getByRole("button", { name: "Open in default app" }),
  ).toBeVisible();
});
