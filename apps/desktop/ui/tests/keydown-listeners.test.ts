// @vitest-environment node
// Page-wide shortcuts go through one hook so they share one modifier rule: ⌘ on macOS, Ctrl on
// Windows, never both. A listener of its own would bring back Ctrl+K or Ctrl+F taken from macOS
// text fields, where they are editing keys.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("../src", import.meta.url));
const HOOK = "shared/keyboard.ts";

const HOW =
  `Listen for page-wide keys with useShortcut from src/${HOOK}, which applies the platform's ` +
  "command modifier (⌘ on macOS, Ctrl on Windows); keys for one element use its onKeyDown.";

// Listening on window, document or any other target, by method or by handler property.
const KEY_LISTENER = /addEventListener\(\s*["'`]key(?:down|up|press)["'`]|\.onkey(?:down|up|press)\s*=/g;

/** Each registration in `text`, as the line it starts on; the event name may be on the next line. */
function listenerLines(text: string): number[] {
  return [...text.matchAll(KEY_LISTENER)].map((match) => text.slice(0, match.index).split("\n").length);
}

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.tsx?$/.test(entry.name) ? [relative(SRC, path).replaceAll("\\", "/")] : [];
  });
}

describe("key listeners", () => {
  it("are added only by the shortcut hook", () => {
    const found = sources(SRC).flatMap((file) =>
      listenerLines(readFileSync(join(SRC, file), "utf8")).map((line) => `src/${file}:${line}`),
    );
    const elsewhere = found.filter((place) => !place.startsWith(`src/${HOOK}:`));
    expect(elsewhere, `${elsewhere.join("\n")}\n\n${HOW}`).toEqual([]);
    expect(found, `the hook in src/${HOOK} moved; update HOOK in this test`).not.toEqual([]);
  });

  it("are recognised on the window and the document, by method or property, on one line or two", () => {
    for (const code of [
      'window.addEventListener("keydown", onKey);',
      "document.addEventListener('keyup', onKey, true);",
      "target.addEventListener(`keypress`, onKey)",
      "window.onkeydown = onKey;",
      'document.addEventListener(\n  "keydown",\n  onKey,\n);',
    ])
      expect({ code, lines: listenerLines(`const a = 1;\n${code}`) }).toEqual({ code, lines: [2] });
    expect(listenerLines("<div onKeyDown={onKey}>")).toEqual([]);
  });
});
