// Capture the v1 design comparison. To add a scene, export a `shots` array from a *-screens.ts
// module alongside this runner, and the `server` its shots are taken on: the real engine over
// fixtures/engine-preview through catch-dev-server.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { chromium, type Browser } from "@playwright/test";

import { designNow } from "../e2e-engine/dev-server.ts";
import { captureScreens, type ServerName } from "./screen-capture.ts";
import { startEngineScreens } from "./screen-engine.ts";
import { loadScreens } from "./screen-scenarios.ts";

const UI = fileURLToPath(new URL("..", import.meta.url));
const OUT = join(UI, "screens");

const shots = await loadScreens();
const servers = [...new Set(shots.map((shot) => shot.server))];
mkdirSync(OUT, { recursive: true });

const engine = await startEngineScreens(servers);
let browser: Browser | undefined;
try {
  browser = await chromium.launch();
  for (const locale of ["zh-CN", "en-US"] as const) {
    const options = {
      viewport: { width: 1280, height: 800 },
      deviceScaleFactor: 2,
      colorScheme: "dark" as const,
      locale,
      // The sample conversations happen at 16:38 in Beijing.
      timezoneId: "Asia/Shanghai",
      // The design draws the macOS window with the traffic lights in the rail.
      userAgent:
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15",
    };
    const inLocale = shots.filter((shot) => (shot.locale ?? "zh-CN") === locale);
    for (const name of servers satisfies ServerName[]) {
      const context = await browser.newContext(options);
      await captureScreens(
        context,
        inLocale.filter((shot) => shot.server === name),
        engine.host(name),
        engine.server(name),
        designNow,
        OUT,
      );
      await context.close();
    }
  }
} finally {
  await browser?.close();
  engine.stop();
}
