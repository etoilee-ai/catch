import { defineConfig, devices } from "@playwright/test";
import { designMoment } from "./e2e-engine/dev-server.ts";

// Each fixture owns a store. Both browsers use the same four servers.
const port = process.env.CATCH_ENGINE_PORT ?? "4180";
const projectsReady = `http://127.0.0.1:${port}/ready`;
const projectsPreview = "http://localhost:4174";
const homePort = process.env.CATCH_ENGINE_HOME_PORT ?? "4181";
const designPort = process.env.CATCH_ENGINE_DESIGN_PORT ?? "4182";
const contentPort = process.env.CATCH_ENGINE_CONTENT_PORT ?? "4183";
const captureClock = process.env.CATCH_SEARCH_CAPTURE ? ` --now ${designMoment}` : "";
const fixtures = "../../../fixtures/engine-preview";
// CI builds the server first and passes its path; locally cargo builds it on demand.
// The agent-home server starts its scripted agent, catch-fake-acp-agent, from beside its binary.
const server =
  process.env.CATCH_DEV_SERVER ??
  "cargo build --quiet --locked -p catch-dev-server && cargo run --quiet --locked -p catch-dev-server --";
const suites = [
  { name: "chromium", testMatch: "**/e2e-engine/*.spec.ts", baseURL: projectsPreview },
  { name: "agent-home", testMatch: "agent-home/**/*.spec.ts", baseURL: "http://localhost:4175" },
  { name: "design", testMatch: "design/**/*.spec.ts", baseURL: "http://localhost:4176" },
  { name: "content", testMatch: "content/**/*.spec.ts", baseURL: "http://localhost:4177" },
];

export default defineConfig({
  testDir: "e2e-engine",
  // Mixed-browser runs share stores. Only the WebKit-only CI invocation raises this limit.
  fullyParallel: false,
  workers: 1,
  reporter: process.env.CI ? "github" : "list",
  // CI uploads test-results when a flow fails: the page's state then, beside the error context.
  use: { locale: "zh-CN", screenshot: "only-on-failure" },
  projects: ["chromium", "webkit"].flatMap((browser) =>
    // Playwright shards in project order. Put content before design so both WebKit shards
    // can start the large design suite alongside an independent fixture straight away.
    (browser === "webkit" ? suites.toReversed() : suites).map(({ name, testMatch, baseURL }) => ({
      name: browser === "chromium" ? name : name === "chromium" ? "webkit" : `${name}-webkit`,
      // Flows in the same project reset and edit the same store.
      workers: 1,
      testMatch,
      use: {
        ...devices[browser === "chromium" ? "Desktop Chrome" : "Desktop Safari"],
        userAgent: undefined,
        timezoneId: name === "design" || name === "content" ? "Asia/Shanghai" : undefined,
        baseURL,
      },
    })),
  ),
  // Playwright starts every top-level server even when only one project is selected.
  webServer: [
    {
      command: `${server} --fixture ${fixtures}/projects.json --port ${port}${captureClock}`,
      // Ready once the first sync finished, so an empty answer means what it says.
      url: projectsReady,
      reuseExistingServer: false,
      timeout: 600_000,
    },
    {
      command: `${server} --fixture ${fixtures}/agent-home.json --port ${homePort}`,
      url: `http://127.0.0.1:${homePort}/ready`,
      reuseExistingServer: false,
      timeout: 600_000,
    },
    {
      command: `${server} --fixture ${fixtures}/design.json --port ${designPort} --now ${designMoment}`,
      url: `http://127.0.0.1:${designPort}/ready`,
      reuseExistingServer: false,
      timeout: 600_000,
    },
    {
      command: `${server} --fixture ${fixtures}/content.json --port ${contentPort} --now ${designMoment}`,
      url: `http://127.0.0.1:${contentPort}/ready`,
      reuseExistingServer: false,
      timeout: 600_000,
    },
    {
      command: "vite build --mode engine && vite preview --mode engine",
      env: { CATCH_ENGINE_PORT: port },
      url: projectsPreview,
      reuseExistingServer: false,
    },
    {
      command: "vite preview --mode engine --port 4175",
      env: { CATCH_ENGINE_PORT: homePort },
      url: "http://localhost:4175",
      reuseExistingServer: false,
    },
    {
      command: "vite preview --mode engine --port 4176",
      env: { CATCH_ENGINE_PORT: designPort },
      url: "http://localhost:4176",
      reuseExistingServer: false,
    },
    {
      command: "vite preview --mode engine --port 4177",
      env: { CATCH_ENGINE_PORT: contentPort },
      url: "http://localhost:4177",
      reuseExistingServer: false,
    },
  ].filter(
    ({ url }) => process.env.CATCH_CHROMIUM_SMOKE !== "1" || url === projectsReady || url === projectsPreview,
  ),
});
