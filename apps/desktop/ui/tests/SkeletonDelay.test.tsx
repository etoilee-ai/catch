import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SkeletonRows } from "../src/shared/states";
import { TranscriptSkeleton } from "../src/features/projects/conversation/TranscriptSkeleton";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const advance = (ms: number) => act(() => vi.advanceTimersByTime(ms));

for (const [name, skeleton] of [
  ["Markdown document", <SkeletonRows key="library" count={6} label="Reading" delayed />],
  ["project conversation", <TranscriptSkeleton key="project" label="Reading" />],
] as const) {
  it(`${name} waits 300ms before showing its skeleton`, () => {
    const view = render(skeleton);
    const placeholder = view.container.firstElementChild!;
    expect(getComputedStyle(placeholder).visibility).toBe("hidden");
    advance(299);
    expect(getComputedStyle(placeholder).visibility).toBe("hidden");
    advance(1);
    expect(getComputedStyle(placeholder).visibility).toBe("visible");
    view.rerender(<p>Content has arrived</p>);
    expect(view.container.textContent).toBe("Content has arrived");
  });

  it(`${name} never flashes a skeleton after a fast read`, () => {
    const view = render(skeleton);
    advance(100);
    view.rerender(<p>Content has arrived</p>);
    expect(vi.getTimerCount()).toBe(0);
    advance(500);
    expect(view.container.textContent).toBe("Content has arrived");
  });

  it(`${name} gives each newly selected document its own delay`, () => {
    const view = render(<div key="first">{skeleton}</div>);
    advance(250);
    view.rerender(<div key="second">{skeleton}</div>);
    advance(50);
    expect(getComputedStyle(view.container.firstElementChild!.firstElementChild!).visibility).toBe("hidden");
    advance(250);
    expect(getComputedStyle(view.container.firstElementChild!.firstElementChild!).visibility).toBe("visible");
  });
}
