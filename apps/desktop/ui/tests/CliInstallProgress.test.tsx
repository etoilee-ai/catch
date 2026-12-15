import { act, cleanup, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import type { CliInstallView } from "../src/api";
import { CliInstallRecovery } from "../src/widgets/CliInstallRecovery";
import { testData } from "./fixture";
import { createFakeApi } from "./support/fakeApi";
import { renderWithProviders } from "./support/renderWithProviders";

afterEach(cleanup);

it("reads the completed state after a delayed stale progress reply overlaps the final event", async () => {
  const active: CliInstallView = {
    blocked: null,
    action: "install",
    publisher: "OpenAI",
    source: null,
    location: "/fixture/bin/cli",
    phase: "installing",
    operation: "owned-operation",
    plan_id: null,
    detail: null,
  };
  const ready: CliInstallView = { ...active, action: "ready", phase: null, operation: null };
  const api = createFakeApi({
    ...testData,
    cliInstallPlan: active,
    cliInstallResult: { failure: null, authentication: "required", detail: null },
  });
  let reads = 0;
  let changed!: () => void;
  let release!: (plan: CliInstallView) => void;
  renderWithProviders(<CliInstallRecovery agent="codex" onReady={async () => {}} />, {
    api: {
      ...api,
      chatCliInstallPlan: async () => {
        reads++;
        return reads === 1
          ? active
          : reads === 2
            ? new Promise((resolve) => {
                release = resolve;
              })
            : ready;
      },
      onChatChanged: async (callback) => {
        changed = callback;
        return () => {};
      },
    },
  });
  await screen.findByRole("button", { name: "取消安装" });
  await act(async () => changed());
  await waitFor(() => expect(reads).toBe(2));
  await act(async () => {
    changed();
    await new Promise((resolve) => setTimeout(resolve, 60));
    release(active);
  });
  await waitFor(() => expect(screen.queryByRole("button", { name: "取消安装" })).toBeNull());
  expect(reads).toBeGreaterThanOrEqual(3);
});
