# Design sample on the real engine

`../design.json` is an agent-home fixture for `catch-dev-server`: run it with
`--now 2026-11-17T16:38:00+08:00`, the moment the design screenshots pin, and the real Claude Code
and Codex adapters sync the design sample of `docs/design/v1` from agent files.

`generate.py` writes `home/` (run it with any Python 3 after changing it):

- **Record shapes are real.** Every record is a copy of one Claude Code or Codex really wrote,
  read from the recorded fixtures `fixtures/claude-code/2.1.325/projects/example-content`,
  `fixtures/claude-code/2.1.328/projects/-home-user` and `fixtures/codex/0.170.0`; only content,
  ids, paths and times are replaced. Codex sessions are 0.170.0 code-mode rollouts (`exec` calls,
  `CommandExecution` and `FileChange` items); Claude Code sessions are 2.1.328 records with Bash,
  Read, Write and Edit tool calls and their results.
- **Content is the design sample.** First prompts, titles, last replies, turn counts, files and
  times and later prompts are maintained in `generate.py` (`CONVERSATIONS`); activity spans
  in `SPANS`; artifact texts in its content constants (`STREAMING_PLAN`, `PRD`,
  `COMPETITORS` and the other content constants); the turns in between come from
  `docs/design/v1/source/Conversations.dc.html`. Where the sample names no file, the edited
  source files (`src/ProjectPage.tsx`, `src/tray.ts`, the c4 test samples, …), command outputs and
  the board/asset stubs under `design/ui-demo/` are minimal placeholders. Long turns read the file
  they work on every four minutes so the timeline draws them as one span, as the design does.
- **Paths.** The sample's home is `/Users/me`; `design.json` writes the server's own home in its
  place in the agent files. The project folders (READMEs giving each project's purpose, artifacts
  at their last version, the screenshots the reports use) are copied as they are.

`design.json`'s `edits` make the user's settings in Catch through the edits the UI sends: the
projects' colors, the excluded folder and the two first prompts the design marks as common (the
design draft's and the PRD's, named by the sentence keys the engine gives them). `folders_allowed` records that the user let Catch into
the Downloads, where `catch-playground` is, so on macOS it is grouped as the design shows.

Not reproduced: the merged `build` worktree (it holds no conversation, so there is no project to
merge); the home chart's earlier weeks and the repeated-prompt
counts (conversations the sample does not contain); the PNG artifact, since Catch finds files a
command wrote only for office documents (pdf, docx, xlsx, pptx); codex's unreadable rollouts in
source health, which a test or a screen makes with the dev server's faults (`isolate`).
