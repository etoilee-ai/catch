// Renders the v1 design into docs/design/v1: one image per page and per state the design can be
// clicked into. The design is a claude.ai Design artifact; its boards only draw with the artifact's
// runtime, which is not ours to commit, so this reads both from a folder downloaded from the artifact.
//
//   node apps/desktop/ui/scripts/render-design.ts <artifact folder> <docs/design/v1>
//
// The artifact folder holds the artifact's files at their published paths: `project/*.dc.html` and
// `artifact-type/dc-runtime.js` (docs/design/v1/README.md says how to get them).
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { chromium, type Page } from "@playwright/test";

const [artifact, out] = process.argv.slice(2);
if (artifact === undefined || out === undefined) {
  throw new Error("usage: node render-design.ts <artifact folder> <output folder>");
}

const HOST = "http://design.local";

/** What to do on a board before taking a picture of it. */
interface Shot {
  file: string;
  board: string;
  act?: (page: Page) => Promise<void>;
}

const shots: Shot[] = [
  { file: "home.png", board: "Main" },
  {
    file: "home-activity-tooltip.png",
    board: "Main",
    act: async (page) => {
      // The activity column of the first project, where the design draws its tooltip.
      const row = await page.getByText("catch-playground", { exact: true }).nth(1).boundingBox();
      if (row === null) throw new Error("the home board has no project row");
      await page.mouse.move(793, row.y + 8);
    },
  },
  {
    file: "rail-agents-tooltip.png",
    board: "Main",
    act: (page) => page.getByText("4 个 Agent").first().hover(),
  },
  { file: "all-projects.png", board: "Conversations" },
  {
    file: "all-projects-conversation.png",
    board: "Conversations",
    act: (page) => page.getByText("把 Codex 适配器改成流式读取", { exact: true }).first().click(),
  },
  {
    file: "all-projects-artifact-preview.png",
    board: "Conversations",
    act: (page) => page.getByText("Codex 适配器流式读取方案", { exact: true }).first().click(),
  },
  { file: "project.png", board: "Project" },
  { file: "artifacts.png", board: "Artifacts" },
  {
    file: "artifacts-tooltip.png",
    board: "Artifacts",
    act: (page) => page.getByText("Codex 适配器流式读取方案", { exact: true }).first().hover(),
  },
  { file: "prompts.png", board: "Prompts" },
  {
    file: "prompts-frequent.png",
    board: "Prompts",
    act: (page) => page.getByText("常用", { exact: true }).first().click(),
  },
  { file: "first-run.png", board: "Onboarding" },
  { file: "settings.png", board: "Settings" },
  { file: "states.png", board: "States" },
];

/** The artifact's files a board asks for; nothing else leaves the page. */
function served(pathname: string): string | null {
  if (pathname === "/support.js") return join(artifact!, "artifact-type", "dc-runtime.js");
  if (pathname.endsWith(".dc.html")) return join(artifact!, "project", pathname.slice(1));
  return null;
}

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 });
await page.route("**/*", async (route) => {
  const url = new URL(route.request().url());
  const file = url.origin === HOST ? served(decodeURIComponent(url.pathname)) : null;
  if (file === null || !existsSync(file)) return route.abort();
  await route.fulfill({
    contentType: file.endsWith(".js") ? "text/javascript" : "text/html",
    body: readFileSync(file),
  });
});
for (const shot of shots) {
  await page.goto(`${HOST}/${shot.board}.dc.html`);
  // The runtime draws the board into #dc-root; the board is its 1280 × 800 window.
  const board = page.locator("#dc-root > div > div").first();
  await board.waitFor();
  await shot.act?.(page);
  await page.waitForTimeout(500);
  await board.screenshot({ path: join(out, shot.file) });
  console.warn(`rendered ${shot.file}`);
}
await browser.close();
