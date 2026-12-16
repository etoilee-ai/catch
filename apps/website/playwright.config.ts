import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/browser",
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  use: { baseURL: "http://127.0.0.1:4871", trace: "retain-on-failure" },
  webServer: [
    { name: "source", port: 4871, version: "" },
    { name: "release", port: 4872, version: "0.2.0" },
    { name: "mac", port: 4897, version: "0.2.0" },
  ].map(({ name, port, version }) => ({
    command: `pnpm exec astro build --outDir .astro/${name} && pnpm exec astro preview --outDir .astro/${name} --host 127.0.0.1 --port ${port} --ignore-lock`,
    url: `http://127.0.0.1:${port}/catch/`,
    reuseExistingServer: false,
    env: {
      ASTRO_TELEMETRY_DISABLED: "1",
      PUBLIC_CATCH_VERSION: version,
      PUBLIC_CATCH_WINDOWS: name === "mac" ? "false" : "true",
    },
  })),
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "webkit", use: { ...devices["Desktop Safari"] } },
  ],
});
