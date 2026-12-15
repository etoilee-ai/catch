import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import type { Api, UiPage } from "../src/api";
import { createUiHealth, UiHealthContext, useUiHealth } from "../src/app/ui-health";
import { LocaleProvider } from "../src/lib/LocaleProvider";
import { RenderBoundary } from "../src/shared/RenderBoundary";

beforeEach(() => vi.spyOn(console, "error").mockImplementation(() => {}));
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function Failing(): never {
  throw new Error("fixture render failure");
}

test("a page that fails as it first renders is reported as that page, not the one before", () => {
  const report = vi.fn<Api["reportUiHealth"]>().mockResolvedValue(undefined);
  const health = createUiHealth({ reportUiHealth: report }, document.body);
  function App() {
    const [page, setPage] = useState<UiPage>("home");
    useUiHealth(true, true, page);
    return page === "search" ? <Failing /> : <button onClick={() => setPage("search")}>search</button>;
  }
  // As main.tsx wires it: the root reports what an error boundary caught.
  render(
    <LocaleProvider systemLanguage="zh">
      <UiHealthContext value={health}>
        <RenderBoundary resetKey="page">
          <App />
        </RenderBoundary>
      </UiHealthContext>
    </LocaleProvider>,
    { onCaughtError: () => health.renderFailed() },
  );
  fireEvent.click(screen.getByRole("button", { name: "search" }));
  expect(report).toHaveBeenCalledWith("render_failed", "search");
  health.dispose();
});
