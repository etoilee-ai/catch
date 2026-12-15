import { cleanup, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { testData } from "./fixture";
import { openProject, renderApp } from "./renderApp";

const platform = vi.hoisted(() => ({ mac: true }));
vi.mock("../src/lib/platform", () => ({
  get isMac() {
    return platform.mac;
  },
  get isWindows() {
    return !platform.mac;
  },
}));

afterEach(cleanup);

for (const mac of [true, false]) {
  it(`keeps title dragging ${mac ? "enabled on macOS" : "off on Windows"} and controls interactive`, async () => {
    platform.mac = mac;
    renderApp(testData);
    await openProject("storefront");
    const title = await screen.findByRole("heading", { name: "storefront" });
    const row = title.parentElement!;
    const square = row.querySelector(".project-band-square")!;
    // Tauri's bare attribute only handles the actual mouse target, not its children.
    for (const target of [row, square, title]) {
      expect(target.hasAttribute("data-tauri-drag-region")).toBe(mac);
    }
    const copy = screen.getByRole("button", { name: "复制上下文" });
    const edit = await screen.findByRole("button", { name: "编辑项目描述" });
    for (const control of [copy, edit]) {
      expect(control.hasAttribute("data-tauri-drag-region")).toBe(false);
    }
    expect(title.closest("header")!.hasAttribute("data-tauri-drag-region")).toBe(false);
  });
}
