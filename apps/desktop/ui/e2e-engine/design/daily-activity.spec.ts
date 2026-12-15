import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import type { Locator } from "@playwright/test";

import { devServerClient } from "../dev-server";
import { settled } from "../support/settle";
import { codexFiles, codexSessions } from "./sample";
import { designPort, expect, homeDir, test } from "./test";

const server = devServerClient(designPort);
// Set before page-fixture reset, which shares the test's timeout budget with both indexing phases.
test.describe.configure({ timeout: 90_000 });
const heights = (locator: Locator) =>
  locator.evaluateAll((elements) =>
    elements.map(
      (element) =>
        (
          element as unknown as {
            getBoundingClientRect(): { height: number };
          }
        ).getBoundingClientRect().height,
    ),
  );

/** Clones recorded sessions only in the preview's disposable home, where the real watcher reads them. */
async function addSessions(name: string, claude: number, codex: number) {
  const home = await homeDir();
  const project = join(home, "work", name);
  await mkdir(join(project, ".git"), { recursive: true });
  const previous = `${home}/Downloads/示例/client/catch-playground`;
  const claudeId = "952ea328-d423-51ab-b41f-fe2e5a764f15";
  const sources = [
    {
      file: `.claude/projects/-Users-me-Downloads----client-catch-playground/${claudeId}.jsonl`,
      id: claudeId,
      count: claude,
    },
    { file: codexFiles.streaming, id: codexSessions.streaming, count: codex },
  ];
  for (const source of sources) {
    const text = await readFile(join(home, source.file), "utf8");
    await Promise.all(
      Array.from({ length: source.count }, async () => {
        const id = randomUUID();
        const file = join(
          home,
          dirname(source.file),
          source.file.endsWith(`${claudeId}.jsonl`)
            ? `${id}.jsonl`
            : `rollout-2026-11-17T15-57-57-${id}.jsonl`,
        );
        await writeFile(file, text.replaceAll(source.id, id).replaceAll(previous, project));
      }),
    );
  }
  await server.call("retrySync");
}

for (const width of [1280, 720]) {
  test(`keeps daily stacks and the home frame fixed through a 120-session peak at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/");
    const main = page.getByRole("main");
    const row = main.getByRole("button", { name: /^catch-playground/ });
    const chart = row.locator(".activity-chart");
    const today = chart.locator(".activity-column").last();
    await expect(chart).toHaveAccessibleName(/近 14 天/);
    await expect(today.locator(".activity-stack")).toBeVisible();
    await expect(chart.locator(".activity-column")).toHaveCount(14);
    await addSessions("activity-six", 4, 2);
    await addSessions("activity-three", 3, 0);
    const six = main.getByRole("button", { name: /^activity-six/ });
    const three = main.getByRole("button", { name: /^activity-three/ });
    await expect(six).toContainText("对话6", { timeout: 30_000 });
    await expect(three).toContainText("对话3", { timeout: 30_000 });
    // Purposes arrive independently of activity; both must settle before the frame is measured.
    await expect(six.locator(".home-purpose")).toHaveText(/\S/);
    await expect(three.locator(".home-purpose")).toHaveText(/\S/);
    const before = await heights(row);
    const cardBefore = await heights(main.locator(".home-projects"));
    await expect.poll(() => heights(chart)).toEqual([24]);

    const peak = six.locator(".activity-stack").last();
    await expect.poll(() => heights(peak)).toEqual([24]);
    await expect.poll(() => heights(peak.locator(".activity-cell"))).toEqual([16, 8]);
    await expect.poll(() => heights(three.locator(".activity-stack").last())).toEqual([12]);
    const empty = chart.locator(".activity-column > .activity-cell").first();
    await expect.poll(() => heights(empty)).toEqual([1]);

    await addSessions("activity-three", 117, 0);
    const peakRow = three;
    await expect(peakRow).toContainText("对话120", { timeout: 30_000 });
    await expect.poll(() => heights(peakRow.locator(".activity-stack").last())).toEqual([24]);
    await expect.poll(() => heights(peak)).toEqual([2]);
    await expect.poll(() => heights(today.locator(".activity-stack"))).toEqual([2]);
    await expect.poll(() => heights(row)).toEqual(before);
    await expect.poll(() => heights(chart)).toEqual([24]);
    await expect.poll(() => heights(main.locator(".home-projects"))).toEqual(cardBefore);
    await today.hover();
    await expect(row.locator(".activity-card")).toContainText("Claude Code2 个对话");
    await expect(row.locator(".activity-card")).toContainText("Codex3 个对话");
    await row.click();
    await expect(main.getByRole("heading", { name: "catch-playground" })).toBeVisible();
  });
}

test("draws fourteen one-pixel markers when every day's count is zero", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2027-01-17T16:38:00+08:00"));
  await page.goto("/");
  const row = page.getByRole("main").getByRole("button", { name: /^catch-playground/ });
  const chart = row.locator(".activity-chart");
  await expect(chart).toHaveAccessibleName(/Claude Code 0 个对话.*Codex 0 个对话/);
  await expect(chart.locator(".activity-stack")).toHaveCount(0);
  await expect.poll(() => heights(chart.locator(".activity-cell"))).toEqual(Array<number>(14).fill(1));
  await expect.poll(() => heights(chart)).toEqual([24]);
  await chart.locator(".activity-column").last().hover();
  await expect(row.locator(".activity-card").getByText("没有", { exact: true })).toHaveCount(2);
});

test("reads days with the row's arrow keys and still opens the project with Enter", async ({ page }) => {
  await page.goto("/");
  const main = page.getByRole("main");
  const row = main.getByRole("button", { name: /^catch-playground/ });
  await expect(row.locator(".activity-stack").last()).toBeVisible();
  await expect(row.locator(".home-purpose")).toHaveText(/\S/);
  await row.focus();
  await expect(row).not.toHaveAccessibleName(/今天 ·|11 月 16 日/);
  const status = row.locator("..").getByRole("status");
  await expect(row).toHaveAccessibleDescription(/左右方向键.*Enter 打开项目/);
  await expect(status).toContainText("Claude Code 2 个对话，Codex 3 个对话");
  await row.press("ArrowLeft");
  await expect(status).toContainText("Claude Code 1 个对话，Codex 0 个对话");
  await expect(row).not.toHaveAccessibleName(/今天 ·|11 月 16 日/);
  await expect(row.locator(".activity-card-title")).toContainText("11 月 16 日");
  await row.locator(".activity-column").first().hover();
  await expect(status).toContainText("Claude Code 0 个对话，Codex 0 个对话");
  await main.getByRole("heading", { level: 1 }).hover();
  await expect(status).toContainText("Claude Code 1 个对话，Codex 0 个对话");
  await expect(row.locator(".activity-card-title")).toContainText("11 月 16 日");
  await row.press("ArrowLeft");
  await expect(row.locator(".activity-card-title")).toContainText("11 月 15 日");
  await row.press("Escape");
  await expect(row.locator(".activity-card")).toHaveCount(0);
  await expect(status).toHaveText("");
  await row.press("ArrowRight");
  await expect(row.locator(".activity-card-title")).toContainText("11 月 16 日");
  const oldest = row.locator(".activity-column").first();
  await oldest.hover();
  await row.press("ArrowLeft");
  await expect(oldest).toHaveAttribute("data-hovered", "true");
  await main.getByRole("heading", { level: 1 }).hover();
  await expect(oldest).toHaveAttribute("data-hovered", "true");
  await expect(row).toBeFocused();
  await row.press("Enter");
  await expect(main.getByRole("heading", { name: "catch-playground" })).toBeVisible();
});

test("shares one card across rows and restores the focused row after another chart is left", async ({
  page,
}) => {
  await page.goto("/");
  const main = page.getByRole("main");
  const upper = main.getByRole("button", { name: /^catch-playground/ });
  const lower = main.getByRole("button", { name: /^catch\s/ });
  await expect(lower.locator(".activity-stack").last()).toBeVisible();
  await settled(page);
  // A pointer already over this column would not enter again when hover moves to the same point.
  await main.getByRole("heading", { level: 1 }).hover();
  await upper.focus();
  await upper.press("ArrowLeft");
  await lower.locator(".activity-column").last().hover();
  await expect(main.locator(".activity-card")).toHaveCount(1);
  await expect(upper.locator(".activity-card")).toHaveCount(0);
  await expect(lower.locator(".activity-card")).toHaveCount(1);
  await main.getByRole("heading", { level: 1 }).hover();
  await expect(main.locator(".activity-card")).toHaveCount(1);
  await expect(upper.locator(".activity-card-title")).toContainText("11 月 16 日");
  await lower.locator(".activity-column").last().hover();
  await upper.press("ArrowLeft");
  await expect(main.locator(".activity-card")).toHaveCount(1);
  await expect(upper.locator(".activity-card-title")).toContainText("11 月 15 日");
  await expect(upper).toBeFocused();
  await upper.press("Escape");
  await main.getByRole("heading", { level: 1 }).hover();
  await lower.locator(".activity-column").last().hover();
  await expect(lower.locator(".activity-card")).toHaveCount(1);
  await upper.press("Escape");
  await expect(main.locator(".activity-card")).toHaveCount(0);
  await expect(upper).toBeFocused();
  await upper.press("ArrowRight");
  await expect(upper.locator(".activity-card-title")).toContainText("11 月 16 日");
});
