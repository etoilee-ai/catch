import { expect, it } from "vitest";
import { previewHit, previewLocation } from "../src/widgets/previewLocation";

it("validates the current file, accounting for ellipses, line breaks and Unicode offsets", () => {
  const body = { snippet: "…📎 证据 位置…", highlights: [[6, 8]] as [number, number][] };
  const text = "开头📎 证据\n位置在这里";
  expect(previewLocation(text, body)).toEqual({ index: text.indexOf("位置"), term: "位置" });
  expect(previewLocation("别处的位置", body)).toBeUndefined();
  expect(previewLocation(text, null)).toBeUndefined();
});

it("skips hidden headings and earlier partial words and spans inline formatting", () => {
  const view = document.createElement("div");
  view.innerHTML =
    '<div class="preview-doc"><h1 hidden>cat</h1><p>catalog</p><p data-excerpt-offset="2">a <strong>ca</strong>t</p></div>';
  const hit = previewHit(
    view,
    previewLocation("catalog\na cat", { snippet: "catalog a cat", highlights: [[10, 13]] }),
  );
  expect(hit?.block).toBe(view.querySelector("p:last-child"));
  expect(hit?.range.toString()).toBe("cat");
});

it.each(["\n", "\u00a0"])("maps a flattened hit back to the rendered whitespace %j", (space) => {
  const view = document.createElement("div");
  const source = "Safari" + space + "上";
  view.innerHTML = '<div class="preview-doc"><p data-excerpt-offset="0">' + source + "</p></div>";
  const hit = previewHit(view, previewLocation(source, { snippet: "Safari 上", highlights: [[0, 8]] }));
  expect(hit?.range.toString()).toBe(source);
});
