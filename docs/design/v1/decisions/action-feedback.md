# Actions in progress: the button turns until it is answered

A button whose action takes a moment is guarded as soon as it is pressed: `Button pending` keeps
the label, marks itself busy for assistive technology, takes no second press and, once the wait is
long enough to see (below), turns a spinner before the label. It stays focusable, marked
`aria-disabled`, so keyboard focus and its ring stay on it while it waits (approved 2026-11-28). A
button with an icon gives the spinner the icon's place. The buttons beside it that would race the
running action wait with it.

An asynchronous file-menu action keeps its wait visible on the trigger after the menu closes
(`MoreMenu pending`). It keeps keyboard focus and blocks mouse and arrow-key reopening until the
action settles; its owner guards repeats from the first press (`usePendingAction`). Failure restores
the menu for another choice. Regression flow: `ui/e2e-engine/content/pending-file-actions.spec.ts`.

Timing (approved 2026-11-28): the guard against a second press and `aria-busy` start with the press;
the spinner only after 300 ms (`PENDING_DELAY_MS`), and once shown it stays at least 400 ms
(`PENDING_MIN_MS`) unless a result, such as a copy's check mark or note, takes its place. So a fast
action, such as showing a file in Finder, shows nothing, and a slow one, such as an agent, a save or
reading a long conversation, turns. A purely local, synchronous change, such as expanding a section
or switching a view, needs no waiting state at all.

Words while something waits are kept for what a spinner cannot say: a failure's reason and next step
(with 「详情」 behind it), waiting on the user or another system, the step or progress of a long
action (「读取中 9/17」, 「正在停止对话和同步…」), or a consequence. Removing the words must lose
something the user needs; a label turned into 「正在保存…」 only repeats the press, so it stays
「保存」 with a spinner.

- Conversation · 停止: busy from the press until the agent answers, and while the snapshot says
  the turn is stopping.
- Conversation · 重新连接: stays in place and turns while reconnecting; 关闭连接 and
  用这段上下文新开对话 wait with it. The login card's 重新连接 / 重新检查 turn the same way.
- Conversation · 复制上下文 from the ▾ menu or ⌘C / Ctrl+C: the note at the foot of the page turns
  with 「正在复制对话上下文」 while the context is read, then becomes the masking note; picking the menu
  item again or pressing the shortcut waits instead of copying twice, and the item stays enabled so
  arrow keys still reach it.
- Project band and home · 复制上下文: the button turns in place of its icon, without 「正在复制…」.
  Its completion timing and persistent failures follow [copy actions](copy-actions.md#首页与项目上下文的完成反馈).
- Quit question · 取消 and 仍然退出: the pressed one turns and the other waits; a failure says
  「没能取消关闭」 or 「没能退出」 and pressing it again tries again.

The remaining entries followed in a second round, approved the same way on 2026-11-28:

- A message's copy button: turns in place of its icon while a long body is read in full and copied.
  It stays enabled and keeps focus: a press while a streaming body changes copies the newer text.
- Artifacts page · 在 Finder 中显示 and a used file's path: the folder icon, or the start of the
  path, turns until the file manager or app answers; a press meanwhile does nothing, and the button
  keeps focus in the long list.
- 换个 Agent 接着做 · 脱敏并预览 and 发送并开始, 保存 in Settings · 改名称和颜色 and on the
  project band, Settings · 合并, 取消合并 and 重新显示, and the raw invocation's 复制: the label
  stays, without 「正在开始…」, 「正在保存…」 or 「正在合并…」, and the primary button keeps its
  colour.
- File preview · 打开系统设置 and Settings · diagnostics 复制 turn the same way.

A third round brought the rest in line (approved 2026-11-28, after an audit of the guideline):

- A read failure's 重试 (`ReadError`) stays busy until the read answers.
- Settings · 不再显示, 移回, 立即重新扫描, the sync failure's 重试, 修复 and 回退到备份, and a tool's
  展开完整输出 keep their labels, without 「正在隐藏…」, 「正在重新扫描…」, 「正在重试…」 or 「正在读取…」.
  展开完整输出 waits disabled while any read of the body runs, which the line above it already
  says; 立即重新扫描 and the sync failure's 重试, 修复 and 回退到备份 turn for their own press and
  wait while a sync they did not start runs.
- Refreshes and retries across first run, settings, the board and images, copying in file previews,
  showing a file in Finder from the preview, opening a sign-in or install guide, choosing a working
  directory and 添加 an excluded directory (while its sessions are counted) turn instead of disabling.
- Answering an agent's request: only the pressed answer turns; the others wait.
- A sync failure keeps its title 「正在重新同步会话」 while it retries: it says what is happening,
  not the press.

A fourth round closed what was left (approved 2026-11-28):

- The sync failure's 重试, 修复 and 回退到备份 turn until the sync their press started ends, not
  until the command that asks for it returns: the sync shows as starting before the command
  returns, so the state read after it answers the press.
- First run · 安装 Claude Code and the other install guides: only the pressed one turns; the others
  stay ready, as opening another guide races nothing. Each guide waits and fails on its own, also
  when two are opened together.
- Settings · sources: the 重试 of an agent list or locations that could not be refreshed turns while
  it reads again.

Folder access keeps 「正在等 macOS 的回答…」 while a system dialog waits for the user. Two earlier
approved designs keep their words until they are redrawn: the pinned prompt's 「保存中…」
([button-states-and-keyboard.md](button-states-and-keyboard.md)) and the session location's
「正在保存…」 ([conversation-button-feedback.md](conversation-button-feedback.md)).

Spinners turn unless the system asks for reduced motion. Screens: `extra-action-stopping.png`,
`extra-action-reconnecting.png`, `extra-action-copying-conversation.png`,
`extra-action-copying-project.png`, `extra-action-quit-cancelling.png`,
`extra-action-quitting-anyway.png`, `extra-action-copying-message.png`,
`extra-action-revealing-artifact.png`, `extra-action-starting-handoff.png`,
`extra-action-saving-project.png`, `extra-action-copying-diagnostics.png`,
`extra-action-quit-cancelling-keyboard.png`, `extra-action-hiding-project.png`,
`extra-action-rescanning.png`, `extra-action-retrying-sync.png`,
`extra-action-opening-install-guide.png` and their light variants. Loading
what a page shows follows [loading-states.md](loading-states.md).
