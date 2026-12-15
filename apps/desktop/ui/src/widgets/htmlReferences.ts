export type HtmlReferenceKind = "image" | "style" | "script" | "frame";

/** What a page refers to that the static preview leaves out, and the scripts it does not run. */
export interface HtmlReferences {
  /** Definitely empty; retain the frame whenever markup or CSS could draw something. */
  blank: boolean;
  external: Record<HtmlReferenceKind, string[]>;
  local: Record<HtmlReferenceKind, string[]>;
  inlineScripts: number;
  /** Names of event attributes, such as `onerror`, each once. */
  handlers: string[];
}

const SOURCES: [string, string, HtmlReferenceKind][] = [
  ["img[src], video[src], audio[src], source[src]", "src", "image"],
  ["link[rel~='stylesheet' i][href]", "href", "style"],
  ["script[src]", "src", "script"],
  ["iframe[src], frame[src], embed[src], object[data]", "src", "frame"],
];

const none = (): Record<HtmlReferenceKind, Set<string>> => ({
  image: new Set(),
  style: new Set(),
  script: new Set(),
  frame: new Set(),
});
const lists = (sets: Record<HtmlReferenceKind, Set<string>>): Record<HtmlReferenceKind, string[]> => ({
  image: [...sets.image],
  style: [...sets.style],
  script: [...sets.script],
  frame: [...sets.frame],
});

/** A scheme other than `file:` is somewhere else; a Windows drive path looks like one but is local. */
function external(url: string): boolean {
  if (url.startsWith("//")) return true;
  return /^[a-z][a-z\d+.-]*:/iu.test(url) && !/^file:/iu.test(url) && !/^[a-z]:[/\\]/iu.test(url);
}

/**
 * Reads the page's own text for what it refers to. A parsed document has no browsing context, so
 * nothing it names is fetched and none of its scripts run; the frame's sandbox is left as it is.
 */
export function htmlReferences(text: string): HtmlReferences {
  const doc = new DOMParser().parseFromString(text, "text/html");
  const outside = none();
  const inside = none();
  const add = (raw: string, kind: HtmlReferenceKind) => {
    const url = raw.trim();
    if (url !== "" && !/^(data|blob|about|javascript):/iu.test(url))
      (external(url) ? outside : inside)[kind].add(url);
  };
  for (const [selector, attribute, kind] of SOURCES) {
    for (const element of doc.querySelectorAll(selector)) {
      add(element.getAttribute(attribute) ?? element.getAttribute("data") ?? "", kind);
    }
  }
  for (const element of doc.querySelectorAll("img[srcset], picture > source[srcset]")) {
    for (const url of srcsetUrls(element.getAttribute("srcset") ?? "")) add(url, "image");
  }
  const handlers = new Set<string>();
  for (const element of doc.querySelectorAll("*")) {
    for (const { name } of element.attributes) if (name.startsWith("on")) handlers.add(name);
  }
  return {
    blank: blank(doc),
    external: lists(outside),
    local: lists(inside),
    inlineScripts: doc.querySelectorAll("script:not([src])").length,
    handlers: [...handlers],
  };
}

/** CSS can draw backgrounds or pseudo-elements even without body text. */
function blank(doc: Document): boolean {
  if (
    doc.querySelector("style, [style], body[bgcolor], body[background], link[rel~='stylesheet' i]") !== null
  )
    return false;
  return [...doc.body.childNodes].every((node) => {
    if (node.nodeType === Node.COMMENT_NODE) return true;
    if (node.nodeType === Node.TEXT_NODE) return !node.textContent?.trim();
    return node instanceof Element && node.matches("script, template:not([shadowrootmode])");
  });
}

/** Tokenize candidate URLs before skipping descriptors; commas can be part of a URL. */
function srcsetUrls(value: string): string[] {
  const urls: string[] = [];
  let position = 0;
  const space = /[\t\n\f\r ]/u;
  while (position < value.length) {
    while (position < value.length && (space.test(value[position]!) || value[position] === ",")) position++;
    const start = position;
    while (position < value.length && !space.test(value[position]!)) position++;
    const token = value.slice(start, position);
    if (!token) break;
    urls.push(token.replace(/,+$/u, ""));
    if (token.endsWith(",")) continue;
    let parentheses = false;
    while (position < value.length) {
      const character = value[position++];
      if (character === "," && !parentheses) break;
      if (character === "(") parentheses = true;
      if (character === ")") parentheses = false;
    }
  }
  return urls;
}
