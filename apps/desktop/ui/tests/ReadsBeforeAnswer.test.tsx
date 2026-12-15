import { cleanup, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { testData } from "./fixture";
import { renderApp } from "./renderApp";
import { createFakeApi } from "./support/fakeApi";

afterEach(cleanup);

const never = () => new Promise<never>(() => {});
const rail = () => screen.getByRole("navigation", { name: "页面" });

describe("nothing a read decides shows before it answers", () => {
  it("the rail does not count zero agents while they are read", async () => {
    renderApp(testData, "zh", createFakeApi(testData, { listAgents: never }), "home");
    expect(await screen.findByRole("button", { name: "正在读取 Agent" })).toBeTruthy();
    expect(screen.queryByText("0 个 Agent")).toBeNull();
  });

  it("the rail holds its project rows while the projects are read", async () => {
    renderApp(testData, "zh", createFakeApi(testData, { listProjects: never }), "home");
    expect(await within(rail()).findByRole("status", { name: "正在读取项目" })).toBeTruthy();
  });

  it("the home chart waits for the agents, whose cells it draws", async () => {
    renderApp(testData, "zh", createFakeApi(testData, { listAgents: never }), "home");
    expect((await screen.findAllByRole("img", { name: "正在读取活动" })).length).toBeGreaterThan(0);
  });

  it("the empty page's hint holds its place until the agents are read", async () => {
    const data = { ...testData, projects: [], sessions: [] };
    renderApp(data, "zh", createFakeApi(data, { listAgents: never }), "home");
    expect(await screen.findByRole("heading", { name: "还没有找到对话" })).toBeTruthy();
    expect(screen.getByRole("status", { name: "正在读取 Agent" })).toBeTruthy();
    expect(screen.queryByText(/^ ?等 Agent 的对话/)).toBeNull();
  });
});
