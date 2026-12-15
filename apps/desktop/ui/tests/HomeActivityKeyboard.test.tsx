import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";

import { testData } from "./fixture";
import { renderApp } from "./renderApp";
import { createFakeApi } from "./support/fakeApi";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

it("reads daily counts with the row's arrow keys and keeps the row as the only tab stop", async () => {
  const project = testData.projects[0]!;
  const shown = {
    ...testData,
    projectActivity: [
      {
        project_id: project.id,
        agents: [
          {
            agent: "claude-code",
            by_span: [...Array<number>(12).fill(0), 1, 2],
            conversations: 3,
            in_spans: 3,
          },
          { agent: "codex", by_span: [...Array<number>(12).fill(0), 0, 1], conversations: 1, in_spans: 1 },
        ],
      },
    ],
  };
  renderApp(shown, "zh", createFakeApi(shown), "home");
  const row = await within(screen.getByRole("main")).findByRole("button", {
    name: new RegExp(`^${project.name}`),
  });
  await waitFor(() => expect(row.querySelectorAll(".activity-column")).toHaveLength(14));
  fireEvent.focus(row);
  const status = row.nextElementSibling as HTMLElement;
  expect(status.getAttribute("role")).toBe("status");
  expect(within(row).queryByRole("status")).toBeNull();
  expect(status.textContent).toContain("Claude Code 2 个对话，Codex 1 个对话");
  fireEvent.keyDown(row, { key: "ArrowLeft" });
  expect(status.textContent).toContain("Claude Code 1 个对话，Codex 0 个对话");
  const columns = row.querySelectorAll(".activity-column");
  fireEvent.mouseEnter(columns[0]!);
  expect(status.textContent).toContain("Claude Code 0 个对话，Codex 0 个对话");
  fireEvent.mouseLeave(row.querySelector(".activity-chart")!);
  expect(columns[12]!.getAttribute("data-hovered")).not.toBeNull();
  expect(status.textContent).toContain("Claude Code 1 个对话，Codex 0 个对话");
  for (let index = 0; index < 15; index++) fireEvent.keyDown(row, { key: "ArrowLeft" });
  expect(row.querySelectorAll(".activity-column")[0]!.getAttribute("data-hovered")).not.toBeNull();
  expect(status.textContent).toContain("Claude Code 0 个对话，Codex 0 个对话");
  for (let index = 0; index < 15; index++) fireEvent.keyDown(row, { key: "ArrowRight" });
  expect(status.textContent).toContain("Claude Code 2 个对话，Codex 1 个对话");
  expect(row.querySelectorAll("[tabindex], button, a")).toHaveLength(0);
  fireEvent.keyDown(row, { key: "ArrowLeft" });
  fireEvent.keyDown(row, { key: "Escape" });
  expect(status.textContent).toBe("");
  expect(row.querySelector(".activity-card")).toBeNull();
  fireEvent.mouseLeave(row.querySelector(".activity-chart")!);
  expect(status.textContent).toBe("");
  fireEvent.keyDown(row, { key: "ArrowLeft" });
  expect(columns[11]!.getAttribute("data-hovered")).not.toBeNull();
  fireEvent.blur(row);
  expect(status.textContent).toBe("");
  expect(row.querySelector(".activity-card")).toBeNull();
});

it("moves from the pointer-visible day when keyboard input takes over", async () => {
  const shown = { ...testData, projectActivity: [] };
  const project = testData.projects[0]!;
  renderApp(shown, "zh", createFakeApi(shown), "home");
  const row = await within(screen.getByRole("main")).findByRole("button", {
    name: new RegExp(`^${project.name}`),
  });
  await waitFor(() => expect(row.querySelectorAll(".activity-column")).toHaveLength(14));
  const columns = row.querySelectorAll(".activity-column");
  fireEvent.focus(row);
  fireEvent.mouseEnter(columns[0]!);
  fireEvent.keyDown(row, { key: "ArrowLeft" });
  expect(columns[0]!.getAttribute("data-hovered")).not.toBeNull();
  fireEvent.mouseLeave(row.querySelector(".activity-chart")!);
  expect(columns[0]!.getAttribute("data-hovered")).not.toBeNull();
  fireEvent.keyDown(row, { key: "ArrowRight" });
  expect(columns[1]!.getAttribute("data-hovered")).not.toBeNull();
});

it("shows one row's card at a time and restores the focused row after another chart is left", async () => {
  const shown = { ...testData, projectActivity: [] };
  renderApp(shown, "zh", createFakeApi(shown), "home");
  const main = within(screen.getByRole("main"));
  const upper = await main.findByRole("button", { name: new RegExp(`^${testData.projects[0]!.name}`) });
  const lower = await main.findByRole("button", { name: new RegExp(`^${testData.projects[1]!.name}`) });
  await waitFor(() => expect(lower.querySelectorAll(".activity-column")).toHaveLength(14));
  fireEvent.focus(upper);
  fireEvent.keyDown(upper, { key: "ArrowLeft" });
  fireEvent.mouseEnter(lower.querySelectorAll(".activity-column")[0]!);
  expect(upper.querySelector(".activity-card")).toBeNull();
  expect(lower.querySelector(".activity-card")).not.toBeNull();
  fireEvent.mouseLeave(lower.querySelector(".activity-chart")!);
  expect(upper.querySelectorAll(".activity-column")[12]!.getAttribute("data-hovered")).not.toBeNull();
  expect(lower.querySelector(".activity-card")).toBeNull();
  fireEvent.mouseEnter(lower.querySelectorAll(".activity-column")[0]!);
  fireEvent.keyDown(upper, { key: "ArrowLeft" });
  expect(upper.querySelectorAll(".activity-column")[11]!.getAttribute("data-hovered")).not.toBeNull();
  expect(lower.querySelector(".activity-card")).toBeNull();
  fireEvent.keyDown(upper, { key: "Escape" });
  fireEvent.mouseEnter(lower.querySelectorAll(".activity-column")[0]!);
  expect(lower.querySelector(".activity-card")).not.toBeNull();
  fireEvent.keyDown(upper, { key: "Escape" });
  expect(lower.querySelector(".activity-card")).toBeNull();
  expect(upper.querySelector(".activity-card")).toBeNull();
});

it("keeps a hovered date when the project row receives focus", async () => {
  const data = { ...testData, projectActivity: [] };
  renderApp(data, "zh", createFakeApi(data), "home");
  const row = await within(screen.getByRole("main")).findByRole("button", {
    name: new RegExp("^" + testData.projects[0]!.name),
  });
  await waitFor(() => expect(row.querySelectorAll(".activity-column")).toHaveLength(14));
  const day = row.querySelectorAll(".activity-column")[2]!;
  fireEvent.mouseEnter(day);
  fireEvent.focus(row);
  expect(day.getAttribute("data-hovered")).not.toBeNull();
});
