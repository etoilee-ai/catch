import type { useTranscriptVirtualizer as TranscriptVirtualizer } from "../../src/features/projects/conversation/useTranscriptVirtualizer";

/** jsdom has no row geometry. Render every row while browser tests exercise scrolling. */
export const useTranscriptVirtualizer: typeof TranscriptVirtualizer = (_scroll, entries) => ({
  entries,
  rows: entries.map((entry, index) => ({ key: entry.id, index, start: 0 })),
  total: 100,
  showJump: false,
  bookmark: () => () => {},
  measure: () => {},
  readerInput: () => {},
  cancelNavigation: () => {},
  pauseFollowing: () => {},
  scrollToEnd: () => {},
});
