// @vitest-environment node
import { afterEach, expect, test, vi } from "vitest";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

test("Chromium smoke starts only the projects fixture and its preview", async () => {
  vi.stubEnv("CATCH_CHROMIUM_SMOKE", "1");
  vi.stubEnv("CATCH_ENGINE_PORT", "4199");
  const { default: config } = await import("../playwright.engine.config.ts");
  expect(config.webServer).toEqual([
    expect.objectContaining({
      command: expect.stringContaining("projects.json"),
      url: "http://127.0.0.1:4199/ready",
    }),
    expect.objectContaining({ url: "http://localhost:4174", env: { CATCH_ENGINE_PORT: "4199" } }),
  ]);
});

test("complete suites start all four fixture and preview pairs", async () => {
  vi.stubEnv("CATCH_CHROMIUM_SMOKE", undefined);
  const { default: config } = await import("../playwright.engine.config.ts");
  expect(config.webServer).toHaveLength(8);
});
