import { afterEach, describe, expect, it } from "vitest";

import { isCopyShortcut } from "../src/shared/keyboard";

afterEach(() => {
  document.body.replaceChildren();
  window.getSelection()?.removeAllRanges();
});

/** A key press on a button, as when focus is on a list row. */
function press(init: KeyboardEventInit, target: HTMLElement = document.createElement("button")) {
  if (!target.isConnected) document.body.append(target);
  const event = new KeyboardEvent("keydown", { key: "c", bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
}

describe("the copy shortcut outside macOS", () => {
  it("is Ctrl+C only, so ⌘ and other chords keep their own meaning", () => {
    expect(isCopyShortcut(press({ ctrlKey: true }))).toBe(true);
    expect(isCopyShortcut(press({ metaKey: true }))).toBe(false);
    expect(isCopyShortcut(press({ ctrlKey: true, shiftKey: true }))).toBe(false);
    expect(isCopyShortcut(press({ ctrlKey: true, repeat: true }))).toBe(false);
  });

  it("leaves dialogs alone, native or drawn with a dialog role", () => {
    for (const role of ["dialog", "alertdialog"]) {
      const panel = document.createElement("div");
      panel.setAttribute("role", role);
      const button = document.createElement("button");
      panel.append(button);
      document.body.append(panel);
      expect(isCopyShortcut(press({ ctrlKey: true }, button))).toBe(false);
    }
  });

  it("leaves text fields and selected text to the system's copy", () => {
    expect(isCopyShortcut(press({ ctrlKey: true }, document.createElement("textarea")))).toBe(false);
    const text = document.createElement("p");
    text.textContent = "selected";
    document.body.append(text);
    window.getSelection()?.selectAllChildren(text);
    expect(isCopyShortcut(press({ ctrlKey: true }))).toBe(false);
  });
});
