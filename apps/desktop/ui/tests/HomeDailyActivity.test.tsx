import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { ProjectActivity } from "../src/api";
import { syncWrote, testData } from "./fixture";
import { renderApp } from "./renderApp";
import { createFakeApi } from "./support/fakeApi";

const NOW = new Date(2026, 10, 17, 15);
const project = testData.projects[0]!;
const other = testData.projects[1]!;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.useRealTimers();
});

function activity(project_id: string, claude: number[], codex: number[]): ProjectActivity {
  return {
    project_id,
    agents: [
      { agent: "claude-code", by_span: claude, conversations: 4, in_spans: 4 },
      { agent: "codex", by_span: codex, conversations: 2, in_spans: 2 },
    ].map((agent) => ({
      ...agent,
      by_span: [...Array<number>(14 - agent.by_span.length).fill(0), ...agent.by_span],
    })),
  };
}

function row(name: string) {
  return within(screen.getByRole("main")).getByRole("button", { name: new RegExp(`^${name}`) });
}

function columns(name: string) {
  return row(name).querySelectorAll<HTMLElement>(".activity-column");
}

it("scales by the largest project-day total and divides the stack by agent counts", async () => {
  const shown = {
    ...testData,
    projectActivity: [activity(project.id, [4], [2]), activity(other.id, [3], [0])],
  };
  renderApp(shown, "zh", createFakeApi(shown), "home");
  await waitFor(() => expect(columns(project.name)).toHaveLength(14));
  const peak = columns(project.name)[13]!;
  const half = columns(other.name)[13]!;
  expect(peak.querySelector<HTMLElement>(".activity-stack")?.style.getPropertyValue("--activity-share")).toBe(
    "1",
  );
  expect(half.querySelector<HTMLElement>(".activity-stack")?.style.getPropertyValue("--activity-share")).toBe(
    "0.5",
  );
  const cells = peak.querySelectorAll<HTMLElement>(".activity-cell");
  expect(parseFloat(cells[0]!.style.height)).toBeCloseTo((100 * 4) / 6);
  expect(parseFloat(cells[1]!.style.height)).toBeCloseTo((100 * 2) / 6);
  expect(half.querySelectorAll(".activity-cell")).toHaveLength(1);
  fireEvent.mouseEnter(peak);
  expect(row(project.name).querySelector(".activity-card")?.textContent).toContain("Claude Code4 个对话");
  expect(row(project.name).querySelector(".activity-card")?.textContent).toContain("Codex2 个对话");
});

it("recomputes every row on a peak refresh and keeps exact counts in a small stack", async () => {
  const shown = {
    ...testData,
    projectActivity: [activity(project.id, [4], [2]), activity(other.id, [3], [0])],
  };
  const api = createFakeApi(shown);
  renderApp(shown, "zh", api, "home");
  await waitFor(() => expect(columns(project.name)).toHaveLength(14));
  shown.projectActivity = [activity(project.id, [4], [2]), activity(other.id, [120], [0])];
  act(() => api.announce(syncWrote));
  const small = () => columns(project.name)[13]!.querySelector<HTMLElement>(".activity-stack")!;
  await waitFor(() => expect(small().style.getPropertyValue("--activity-share")).toBe("0.05"));
  fireEvent.mouseEnter(columns(project.name)[13]!);
  expect(row(project.name).querySelector(".activity-card")?.textContent).toContain("Claude Code4 个对话");
  expect(row(project.name).querySelector(".activity-card")?.textContent).toContain("Codex2 个对话");
});

it("shows one empty marker per day, including when every project is quiet", async () => {
  const shown = { ...testData, projectActivity: [] };
  renderApp(shown, "zh", createFakeApi(shown), "home");
  await waitFor(() => expect(columns(project.name)).toHaveLength(14));
  expect(row(project.name).querySelectorAll(".activity-stack")).toHaveLength(0);
  expect(row(project.name).querySelectorAll(".activity-cell:not([data-lit])")).toHaveLength(14);
  fireEvent.mouseEnter(columns(project.name)[13]!);
  expect(within(row(project.name)).getAllByText("没有")).toHaveLength(2);
});
