import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { TelemetrySettings } from "../src/api/telemetry-api";
import { testData } from "./fixture";
import { openSettings, renderApp } from "./renderApp";
import { afterWrite } from "./support/engine-answers";
import { createFakeApi, type FakeData } from "./support/fakeApi";
import { expectTechnicalDetails } from "./support/technicalDetails";

afterEach(cleanup);

/** A build that reports, with both switches on. */
function reporting(): FakeData & { telemetry: TelemetrySettings } {
  return { ...testData, telemetry: { diagnostics: true, usage: true, diagnostic_id: "3f9c2a71" } };
}

/**
 * The fake over `data`, whose shell saves each switch; `diagnosticId` is the ID it answers for
 * diagnostics, which it forgets when they are turned off and starts anew when they are turned on.
 */
function saving(
  data: FakeData & { telemetry: TelemetrySettings },
  diagnosticId: (on: boolean) => string | null,
) {
  return afterWrite(createFakeApi(data), "setTelemetry", (stream, on) => {
    data.telemetry = { ...data.telemetry, [stream]: on };
    if (stream === "diagnostics") data.telemetry.diagnostic_id = diagnosticId(on);
  });
}

describe("diagnostics and usage settings", () => {
  it("says a build that never reports sends nothing, with no switches that would change nothing", async () => {
    renderApp(testData, "zh", createFakeApi(testData));
    openSettings();
    expect(await screen.findByText("这个版本的 Catch 不发送诊断和使用统计。")).toBeTruthy();
    expect(screen.queryByRole("checkbox", { name: /上传错误诊断/ })).toBeNull();
  });

  it("turns diagnostics off without its ID and back on under a new one, leaving usage alone", async () => {
    const data = reporting();
    const api = saving(data, (on) => (on ? "7b04e1d9" : null));
    renderApp(data, "zh", api);
    openSettings();
    const diagnostics = await screen.findByRole("checkbox", { name: /上传错误诊断/ });
    const usage = screen.getByRole("checkbox", { name: /发送使用情况统计/ });
    expect(screen.getByText("3f9c2a71")).toBeTruthy();
    expect(screen.getByText(/不发送对话、提示词、文件名、路径、项目名或搜索词/)).toBeTruthy();

    fireEvent.click(diagnostics);
    await waitFor(() => expect((diagnostics as HTMLInputElement).checked).toBe(false));
    expect(screen.queryByText("诊断编号")).toBeNull();
    expect((usage as HTMLInputElement).checked).toBe(true);

    fireEvent.click(diagnostics);
    await waitFor(() => expect(screen.getByText("诊断编号")).toBeTruthy());
    expect(screen.getByText("7b04e1d9")).toBeTruthy();
    expect(screen.queryByText("3f9c2a71")).toBeNull();
    expect(api.callsOf("setTelemetry")).toEqual([
      ["diagnostics", false],
      ["diagnostics", true],
    ]);
  });

  it("keeps the switch as it was when saving fails, says why and retries", async () => {
    const data = reporting();
    const api = saving(data, (on) => (on ? "7b04e1d9" : null));
    const save = vi
      .spyOn(api, "setTelemetry")
      .mockRejectedValueOnce({ kind: "failed", message: "disk full" });
    renderApp(data, "zh", api);
    openSettings();
    const usage = await screen.findByRole("checkbox", { name: /发送使用情况统计/ });
    fireEvent.click(usage);
    expect(await screen.findByText("没能保存。请重试。")).toBeTruthy();
    expectTechnicalDetails("disk full");
    expect((usage as HTMLInputElement).checked).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() => expect((usage as HTMLInputElement).checked).toBe(false));
    expect(save).toHaveBeenLastCalledWith("usage", false);
  });

  it("says why saving waits while an upload is under way", async () => {
    const data = reporting();
    const api = createFakeApi(data);
    let finish!: () => void;
    vi.spyOn(api, "setTelemetry").mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({ ...data.telemetry, usage: false });
        }),
    );
    renderApp(data, "zh", api);
    openSettings();
    fireEvent.click(await screen.findByRole("checkbox", { name: /发送使用情况统计/ }));
    expect(await screen.findByText("正在保存。如果正在上传，会等这次上传结束。")).toBeTruthy();
    finish();
    await waitFor(() => expect(screen.queryByText(/正在保存/)).toBeNull());
  });
});
