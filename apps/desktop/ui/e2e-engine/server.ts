import { test as base } from "@playwright/test";
import { designNow, devServerClient } from "./dev-server.ts";
import { countEngineReads } from "./support/settle.ts";

export { designNow, type Faults } from "./dev-server.ts";

/** The controls of the catch-dev-server on `port`, and a test that starts each flow over on it. */
export function devServer(port: string) {
  const client = devServerClient(port);
  const test = base.extend({
    page: async ({ page }, run) => {
      await client.startOver();
      await page.clock.setFixedTime(designNow);
      countEngineReads(page);
      await run(page);
    },
  });
  return { ...client, test };
}
