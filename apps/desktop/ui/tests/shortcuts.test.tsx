import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { testData } from "./fixture";
import { renderApp } from "./renderApp";

// The system WebView's user agent says which platform runs; tests choose it here instead.
const platform = vi.hoisted(() => ({ mac: false }));
vi.mock("../src/lib/platform", () => ({
  get isMac() {
    return platform.mac;
  },
  get isWindows() {
    return !platform.mac;
  },
}));

afterEach(cleanup);

/** The projects page's search field, a text field with the page around it. */
async function textField() {
  const field = await screen.findByRole("searchbox", { name: "搜索对话" });
  field.focus();
  return field;
}

const searchPage = () => screen.queryByRole("searchbox", { name: "搜索内容" });

describe("the search shortcut", () => {
  it("is ⌘K on macOS and leaves Ctrl+K to the text field, where it is an editing key", async () => {
    platform.mac = true;
    renderApp(testData);
    const field = await textField();
    // fireEvent reports false when a handler called preventDefault.
    expect(fireEvent.keyDown(field, { key: "k", ctrlKey: true })).toBe(true);
    expect(fireEvent.keyDown(field, { key: "k", ctrlKey: true, metaKey: true })).toBe(true);
    expect(searchPage()).toBeNull();

    expect(fireEvent.keyDown(field, { key: "k", metaKey: true })).toBe(false);
    expect(await screen.findByRole("searchbox", { name: "搜索内容" })).toBeTruthy();
  });

  it("is Ctrl+K on Windows, and ⌘ (the Windows key) does nothing", async () => {
    platform.mac = false;
    renderApp(testData);
    const field = await textField();
    expect(fireEvent.keyDown(field, { key: "k", metaKey: true })).toBe(true);
    expect(searchPage()).toBeNull();

    expect(fireEvent.keyDown(field, { key: "K", ctrlKey: true })).toBe(false);
    expect(await screen.findByRole("searchbox", { name: "搜索内容" })).toBeTruthy();
  });
});
