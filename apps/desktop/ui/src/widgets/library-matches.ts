import { excerptText } from "../shared/markdownLocation";

type Run = { block: HTMLElement; nodes: Node[]; text: string };
export type LibraryHit = {
  block: HTMLElement;
  range: Range;
  text: string;
  offset: number;
  length: number;
  turn: number;
  role?: string;
  at?: number;
};

export const previewBlocks = ".preview-doc :is(p,pre,li,h1,h2,h3,h4,h5,h6,td,th):not([hidden])";

// Keep inline emphasis searchable without joining the text of adjacent list items.
export function libraryMatches(
  view: HTMLElement,
  term: string,
  selector = ".library-markdown :is(p,pre,li,h1,h2,h3,h4,h5,h6,td,th)",
  sourceOffset?: number,
) {
  const pattern = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"), "giu");
  const hits: LibraryHit[] = [];
  function collect(run: Run) {
    const group = run.block.closest<HTMLElement>("[data-first]")?.dataset;
    const at = run.block.closest<HTMLElement>("[data-at]")?.dataset.at;
    let offset = 0;
    let i = 0;
    function point(index: number, end: boolean): [Node, number] {
      while (i < run.nodes.length - 1) {
        const next = offset + (run.nodes[i]!.textContent?.length ?? 0);
        if (index < next || (end && index === next)) break;
        offset = next;
        i++;
      }
      return [run.nodes[i]!, index - offset];
    }
    const anchored = sourceOffset !== undefined;
    const searchable = anchored ? excerptText(run.text) : run.text;
    if (anchored && !searchable.startsWith(term, sourceOffset)) return;
    pattern.lastIndex = sourceOffset ?? 0;
    for (const match of searchable.matchAll(pattern)) {
      const range = document.createRange();
      range.setStart(...point(match.index, false));
      range.setEnd(...point(match.index + match[0].length, true));
      hits.push({
        block: run.block,
        range,
        text: run.text,
        offset: match.index,
        length: match[0].length,
        turn: Number(group?.turn ?? 0),
        role: group?.role,
        at: at ? Number(at) : undefined,
      });
      if (anchored) return;
    }
  }
  let run: Run | undefined;
  const walker = document.createTreeWalker(view, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement;
    if (!parent || parent.closest('[data-code-tools],[role="tooltip"],[aria-hidden="true"]')) continue;
    const block = parent.closest<HTMLElement>(selector);
    if (!block) continue;
    if (run?.block !== block) {
      if (run) collect(run);
      if (run && sourceOffset !== undefined) return hits;
      run = { block, nodes: [], text: "" };
    }
    run.nodes.push(node);
    run.text += node.textContent;
  }
  if (run) collect(run);
  return hits;
}

export function revealHit(hit: LibraryHit, view: HTMLElement) {
  centerHit(hit, view);
  return markHit(hit, "library-current");
}

export function markHit({ block, range }: LibraryHit, key: string) {
  block.dataset.readingMatch = "true";
  if (typeof Highlight !== "undefined" && CSS.highlights) {
    CSS.highlights.set(key, new Highlight(range));
  }
  return () => {
    block.removeAttribute("data-reading-match");
    if (typeof CSS !== "undefined") CSS.highlights?.delete(key);
  };
}

export function centerHit({ block, range }: LibraryHit, view: HTMLElement) {
  // A matching code block may itself be folded inside a work log.
  for (let fold = block.closest("details"); fold; fold = fold.parentElement?.closest("details") ?? null)
    fold.open = true;
  const rect = range.getBoundingClientRect();
  const pane = view.getBoundingClientRect();
  view.scrollTop += rect.top - pane.top + (rect.height - pane.height) / 2;
  const code = block.closest("pre");
  if (code) code.scrollLeft += rect.left - code.getBoundingClientRect().left - code.clientWidth / 2;
}
