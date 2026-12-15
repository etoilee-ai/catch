import { fireEvent, getDefaultNormalizer, screen, within } from "@testing-library/react";
import { expect } from "vitest";

/**
 * The failing system's own words wait behind a 「详情」 at the end of the sentence they explain: not in
 * the page until it is opened, then in the block below the sentence, never in the sentence itself.
 * `container` narrows the search for 「详情」 to one part of the page. Leaves the details closed.
 */
export function expectTechnicalDetails(text: string | RegExp, container?: HTMLElement) {
  const matches = (words: string | null | undefined) =>
    typeof text === "string" ? words === text : text.test(words ?? "");
  const scope = container ? within(container) : screen;
  // The words are kept as they came, line breaks included.
  const exact = { normalizer: getDefaultNormalizer({ collapseWhitespace: false }) };
  expect(screen.queryByText(text, exact), `"${String(text)}" before 「详情」 is opened`).toBeNull();
  const toggle = scope.getAllByRole("button", { name: "详情" }).find((each) => {
    expect(each.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(each);
    const block = document.getElementById(each.getAttribute("aria-controls")!);
    if (matches(block?.querySelector("pre")?.textContent)) return true;
    fireEvent.click(each);
    return false;
  });
  expect(toggle, `「详情」 holding "${String(text)}"`).toBeDefined();
  expect(toggle!.getAttribute("aria-expanded")).toBe("true");
  screen.getByText(text, exact);
  expect(matches(toggle!.parentElement!.textContent)).toBe(false);
  fireEvent.click(toggle!);
  expect(screen.queryByText(text, exact)).toBeNull();
}

/** What a sentence says without the 「详情」 that ends it. */
export function sentenceText(element: Element): string {
  const copy = element.cloneNode(true) as Element;
  copy.querySelector(".details-toggle")?.remove();
  return copy.textContent ?? "";
}
