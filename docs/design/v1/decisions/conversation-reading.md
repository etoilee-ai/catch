# Reading a conversation's history

While the pane reads a recorded conversation, it shows the transcript's shape in the transcript's
place: the timeline, a dot for each speaker, a short name bar and text lines of varied width. 「正在读取对话」
is read aloud by assistive technology but not shown: the shape says that it is loading (2026-11-27,
the user prefers skeletons and spinners to loading text). The shapes breathe slowly unless the system asks
for reduced motion. The real transcript replaces them once the history arrives.

Placeholder shapes use the `--color-skeleton` role, which stays visible on both the page and a pane
in light and dark themes. The design draws no loading state; screens are
`extra-conversation-reading-history.png` and `extra-light-conversation-reading-history.png`.
