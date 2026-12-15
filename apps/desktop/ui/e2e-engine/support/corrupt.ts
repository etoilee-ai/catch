// A corrupted answer between the server and the page: the engine answers what it holds, and the
// browser changes the wire payload on its way (ADR-0013).
import type { Page } from "@playwright/test";

/** Rewrites the answers to `method` on their way to the page, from its next load on. */
export async function corrupt(page: Page, method: string, change: (answer: unknown) => unknown) {
  await page.route(`**/__engine/api/${method}`, async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { ok: unknown };
    await route.fulfill({ response, json: { ok: change(body.ok) } });
  });
}

/** A `chatHistory` answer whose first entry's time is beyond what a date holds. */
export function breakFirstEntry(answer: unknown) {
  const { history, ...rest } = answer as { history: { entries: Record<string, unknown>[] } };
  const entries = history.entries.map((entry, index) => (index === 0 ? { ...entry, at: 1e20 } : entry));
  return { ...rest, history: { ...history, entries } };
}
