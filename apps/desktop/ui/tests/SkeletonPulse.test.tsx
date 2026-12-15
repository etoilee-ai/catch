import { render } from "@testing-library/react";
import { Activity } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PULSE_CYCLE_MS, PULSE_STILL_MS, pulseDelay } from "../src/shared/skeletonPulse";
import { SkeletonRows } from "../src/shared/states";

afterEach(() => vi.restoreAllMocks());

const delayOf = (element: Element) =>
  Number.parseInt((element as HTMLElement).style.getPropertyValue("--skeleton-pulse-delay"), 10);

describe("a placeholder's breathing", () => {
  it("holds still at least a second, then breathes on the beat every placeholder shares", () => {
    for (const now of [0, 500, 1400, 1401, 2399, 7300]) {
      const delay = pulseDelay(now);
      expect(delay).toBeGreaterThanOrEqual(PULSE_STILL_MS);
      expect(delay).toBeLessThan(PULSE_STILL_MS + PULSE_CYCLE_MS);
      expect((now + delay) % PULSE_CYCLE_MS).toBe(0);
    }
  });

  it("is timed again when a hidden page shows its placeholder again", () => {
    // jsdom has no document timeline, so the page's clock is `performance.now()`, which it follows.
    const now = vi.spyOn(performance, "now").mockReturnValue(500);
    const page = (mode: "visible" | "hidden") => (
      <Activity mode={mode}>
        <SkeletonRows count={1} label="正在读取" />
      </Activity>
    );
    const { container, rerender } = render(page("visible"));
    const rows = container.querySelector(".skeleton")!;
    expect(delayOf(rows)).toBe(pulseDelay(500));
    rerender(page("hidden"));
    now.mockReturnValue(3700);
    rerender(page("visible"));
    expect(delayOf(rows)).toBe(pulseDelay(3700));
    expect((3700 + delayOf(rows)) % PULSE_CYCLE_MS).toBe(0);
  });
});
