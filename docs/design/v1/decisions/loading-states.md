# Loading states: shapes and spinners first, never a guessed result

While something is read, the place it will appear shows that it is on its way, in the shape it will
take: a skeleton where content or a field will be, a small spinner where shown content is being
refreshed. Loading text is read aloud by assistive technology but is not the visible cue; text is for
failures and for what the user has to do next.

Until a read answers, nothing it would decide is shown: no empty result, no zero, no invitation to
write something that may already exist.

- Home activity chart: one placeholder bar per row instead of cells, which would read as zero, until
  the range's activity arrives; the same bar stays without pulsing if it cannot be read, beside the error.
- Search: the previous word's results stay, dimmed, while the next word is searched, with a spinner
  at the end of the search box; no empty result is said for a word not yet searched.
- Project band: a skeleton line in place of the description until it is read; the edit button opens
  only then, and 「写一句它是做什么的」 only appears once the project is known to have no description.
- Settings · 改名称和颜色: the description field keeps its frame with two skeleton lines and a spinner
  until the current description is read, so typing cannot replace words the user has not seen; a
  failed read says so with a retry. Once read, a background refresh failure keeps the editable draft.
- Projects board: while artifacts are read a project row says its conversations and shows a short
  bar where the artifact count goes, never 「0 份资料」. While the timeline's activity is read its
  lanes stay empty and one spinner turns at the start of the time axis; rows get no placeholder bars
  of their own, which would cross the lanes into a grid (user feedback, 2026-11-27).
- 换个 Agent 接着做: a spinner turns inside the empty agent picker and the context field keeps its
  frame with skeleton lines and a spinner; 「目标 Agent 不可用」 is said only once the agents were read.
- Conversation pane: the transcript-shaped skeleton of `conversation-reading.md`, without visible text.

减少切换 Markdown 和打开项目会话时的骨架闪现。这两处保留加载区域的
空间，读取持续超过 300ms 才显示骨架；300ms 内完成时直接展示正文。正文和错误都立即替换
占位，不强制延长等待；每次切换重新计时，已缓存的正文直接显示。此延时只影响这两处正文
读取，不改变其他页面的加载反馈，也不延迟已有内容的后台更新。

After an audit of the guideline (approved 2026-11-28):

- Rail: until the agents Catch supports are read, a short bar stands where 「N 个 Agent」 goes, never
  「0 个 Agent」. While the projects are read, bars stand under 全部项目 where their rows go; a
  failure is the page's to say.
- Home: the headline holds its place while today's conversations are read; when that read fails on
  the week or month range it says why with a retry. While no conversation of today has been read, it
  also holds its place until the running sync (starting, waiting for `catch sync`, reading or sorting
  again) finishes and today's conversations are read after it, rather than say 「今天还没有对话」 of
  files not read yet. The activity chart shows its placeholder until the agents, whose cells it
  draws, are read too.
- Settings · 受 macOS 保护的文件夹 (macOS only): a failed read says so with a retry instead of the
  section disappearing as if no project were in one, unless the sync failure already explains it.
- 还没有找到对话: the hint naming the agents holds its place until they are read.

Skeletons hold still for their first second, so a read that answers quickly never flickers; after
that they breathe, fading to 40% and back every 2 s, a stronger pulse than before so a long wait
visibly moves. Placeholders on a page breathe together, each starting on one beat the page shares,
also when they appear at different times. Spinners turn from the start. Both stop when the system
asks for reduced motion.
Screens:
`extra-home-activity-reading.png`, `extra-search-updating.png`, `extra-search-updating-after-none.png`,
`extra-project-purpose-reading.png`, `extra-settings-purpose-reading.png`, `extra-board-reading.png`,
`extra-handoff-reading.png`, `extra-rail-agents-reading.png`,
`extra-rail-projects-reading.png`, `extra-settings-protected-folders-failed.png`,
`extra-no-projects-agents-reading.png` and their light variants.
