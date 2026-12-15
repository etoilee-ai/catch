import { join } from "node:path";

import type { BrowserContext, Page } from "@playwright/test";

import type { DevServerClient, Faults } from "../e2e-engine/dev-server.ts";

/** The catch-dev-server fixtures screens can run on (fixtures/engine-preview). */
export type ServerName = "design" | "content";

/** A picture, the address it opens and what to do there before taking it. */
export interface Shot {
  file: string;
  locale?: "en-US" | "zh-CN";
  /** Also take a light-theme picture of this scene. */
  light?: boolean;
  colorScheme?: "light";
  /** Query of the engine preview's address: only `?sample-preview`, the interactive preview, means anything. */
  query?: string;
  /** The engine's server the shot reads from; a module sets it for all its shots (`server`). */
  server?: ServerName;
  /** The faults the engine's server starts over with for this shot. */
  faults?: Faults;
  /** How the store starts over: a user not in yet, or one who has not let Catch into a protected folder. */
  start?: "first-run" | "folders-unasked" | "markdown-library";
  /** The screen has no rail to wait for (startup); first run never has one. */
  rail?: false;
  /** What the engine's server holds or fails once it started over, before the page opens. */
  prepare?: (server: DevServerClient) => Promise<void>;
  /** Readies the page before it opens: native stand-ins (`addInitScript`) and routes. */
  setup?: (page: Page, server: DevServerClient) => Promise<void>;
  act?: (page: Page, server: DevServerClient) => Promise<void>;
}

/** Takes `shots` on `host`, each after `server` started over for it. */
export async function captureScreens(
  context: BrowserContext,
  shots: Shot[],
  host: string,
  server: DevServerClient,
  now: Date,
  output: string,
) {
  for (const shot of shots) {
    await server.startOver({ faults: shot.faults, start: shot.start });
    await shot.prepare?.(server);
    const page = await context.newPage();
    if (shot.colorScheme) await page.emulateMedia({ colorScheme: shot.colorScheme });
    await page.clock.setFixedTime(now);
    await shot.setup?.(page, server);
    await page.goto(`${host}/${shot.query ?? ""}`);
    if (shot.rail !== false && shot.start !== "first-run") {
      await page.getByRole("navigation", { name: shot.locale === "en-US" ? "Pages" : "页面" }).waitFor();
    }
    await shot.act?.(page, server);
    // Queries settle and hover cards finish appearing.
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(output, shot.file) });
    await page.close();
    console.warn(`screens/${shot.file}`);
  }
}
