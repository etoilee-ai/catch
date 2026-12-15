# ADR-0003: Reopening a conversation in its agent

- Status: accepted, 2026-11-20
- Discussion: PRD FR-17, FR-24, NFR-11

## Context

The developer command `catch resume` runs the agent's resume command in the original directory.
The desktop app continues conversations through [ACP](0006-native-chat.md). Agents differ in how
they resume, and the command reports failures such as a moved directory or missing executable.

## Decisions

1. **The adapter declares how.** `SourceAdapter::resume` builds the command for a session id, or is
   `None` when the agent cannot resume. `AgentInfo::can_resume` is derived from this callback.
2. **The engine does the work.** `catch_engine::resume::resume` checks, before opening anything,
   that the conversation's directory exists and that the user's shell finds the command, then
   starts the terminal for `catch resume`.
3. **The user's shell decides whether the command exists.** Apps started from the Dock or Finder do
   not get the PATH the user's shell sets up, so on macOS a login interactive shell answers
   `command -v`, with a 5-second limit; a shell that never answers does not block the attempt.
   The probe and the launched line name the command the same way, bare when it is a plain name,
   so an alias the probe accepts also runs.
   Windows apps inherit the user's PATH, which is searched with `PATHEXT`, and the file found is
   what the terminal runs: PowerShell would otherwise pick npm's `.ps1` shim, which its default
   execution policy refuses.
4. **Each failure is its own variant** (`ResumeFailure`): unsupported, no directory recorded,
   directory missing, command missing, terminal failed. The CLI reports the corresponding reason.
5. **Terminals.** macOS Terminal and iTerm2 run the command through AppleScript in a new window's
   shell; Windows Terminal starts PowerShell or Command Prompt in the directory with `wt.exe -d`.
   `wt.exe` splits every argument at `;` into separate commands, so semicolons reach it as `\;`;
   it wraps a word holding a space in `"`, so each shell gets its command as one word quoted for
   that shell. Command Prompt expands `%NAME%` even inside quotes and ends a quoted word at a
   `"`, so a program path or argument holding either (or a line break) is refused there before
   any terminal opens (`CannotRunInCommandPrompt`, not a failed launch), with the advice to
   choose PowerShell, which takes every word literally; `/v:off` keeps `!` literal.
   The platform's usual terminal is used until a setting picks one.

## Open items

- Warp and Ghostty (NFR-11): added once their way to run a command in a directory is checked on a
  Mac.
- Every launch path is unit-tested only for the command it builds; opening each terminal needs a
  check on a real Mac and Windows PC.
