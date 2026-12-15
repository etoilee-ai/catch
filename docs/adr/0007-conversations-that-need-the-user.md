# ADR-0007: 要处理的对话 (conversations that need the user)

- Status: accepted for implementation, 2026-11-23; real-device acceptance follows development
- Related decision: native chat in ADR-0006

## Rule

Only conversations Catch runs itself through native chat (ADR-0006) get a state. A conversation run
in a terminal or anywhere else is settled: it has no state and never appears in 要处理. A state
comes only from what Catch saw while running the turn, never from the conversation's words or from
activity in the agents' files, so Catch never guesses that something stopped halfway.

## States

| State | When | Reason shown |
|---|---|---|
| 等你批准或回答 | An open connection has a pending permission or question (form) request | What the agent asks |
| 失败了 | The latest turn ended in an error or a stop reason other than ending the turn, after the user last had the conversation open | The error, redacted, or the stop reason |
| 中断了 | The connection broke during the turn, or Catch quit while it ran (found on the next launch) | The error, or 「Catch 退出时这一轮还没结束」 |
| 完成了 | The latest turn ended normally after the user last had the conversation open | When it ended |
| 进行中 | An open connection is running a turn | When it started |

The list is ordered by state in that order, newest first within each. A conversation leaves it
when:

- the user stopped the turn or closed its conversation (never listed);
- the user had the conversation open when or after the turn ended: a turn that ends while the
  conversation is open counts as seen;
- the user ignored it, until Catch starts another turn in it;
- its latest turn ended more than seven days ago (fixed, not a setting);
- its project is hidden.

A conversation waiting for the user is listed even when ignored or in a hidden project: its agent
cannot go on without them, and the UI does not offer to ignore it. A running turn cannot be ignored
in the UI either; it becomes one of the ended states.

## What is stored

`settings.db` keeps one `chat_run` row per conversation Catch ran: when its latest turn started and
ended, how it ended (completed, failed, stopped, lost, quit), a short reason for failed and lost,
and when the user last viewed and ignored it. The reason is the error message after engine
redaction; nothing the user or the agent said is stored. Viewing or ignoring a conversation Catch
never ran stores nothing.

What is happening now (running, waiting) is not stored: it is read from the open connections when
the list is asked for. The writer applies edits between syncs, so the turns this launch handed it are
also kept in memory, and the list reads their start and end over the stored rows: a turn shows as
its connection does while its write waits. A start or end the writer took stays queued until it is
written, through a failed write or a writer that starts again after a panic or a recovery, so the
remembered turn stays meanwhile. A stored row without an end and without such a turn is judged once
its end is written.

## How turns are observed

`Chats` reports a turn's start when a connection begins running and its end when it stops: the ACP
stop reason (end turn → completed, cancelled → stopped, any other → failed), an error from the
turn (failed), the user's stop or close (stopped), or a broken connection (lost), including an
agent process that exits before answering the turn. Quitting Catch closes every connection without
an end; a writer that opens marks as quit every unended row but this launch's turns, which it knows
from the starts and ends handed to it, not from their times. These reports go to the single writer
thread in one queue, each connection's in the order its state changed; the writer writes the queue
whenever it takes changes, and each write makes the UI reload. While another process holds
the writer (`catch sync`), a turn that starts is not tracked and that conversation stays out of
要处理.

## Precedent

T3 Code derives a status pill from its own runtime events in priority order (pending approval,
awaiting input, working, connecting, completed but unseen), marks a completed turn seen through a
last-visited watermark, lets the user settle a thread, settles threads by themselves after seven
days without activity, and treats sessions it imported from elsewhere as settled. Catch takes the
same approach with its own differences: failed and interrupted turns are named states with their
reason, ignoring replaces settling and lasts until the next turn, there is no snooze, and there is
no tray panel in this phase.

## Consequences

- A conversation run in Catch and then continued in a terminal keeps its Catch state until the user
  views or ignores it or seven days pass.
- Every turn start and end, view and ignore is a settings write followed by a reload of the UI.
