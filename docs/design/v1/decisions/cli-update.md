# CLI update recovery

Approved by the owner on 2026-12-07, following the old CLI recovery screenshot.

An old CLI is recovered inside the conversation. The primary action is 更新并继续 when Catch
recognizes an installation it can update. Catch identifies the actual selected installation,
updates through its package manager on explicit click, checks compatibility, then reconnects the
same conversation with its draft preserved. It sends no prompt. History stays readable throughout.
This recovery also applies when opening or reconnecting discovers an old CLI after an earlier
capability check succeeded; the typed launch failure takes precedence over that cached result.

Manual commands start collapsed, including when automatic updates are unavailable or fail.
The owner's 2026-12-07 refinement keeps manual work behind an explicit in-app disclosure. When
an update cannot run automatically, 查看手动更新步骤 is the primary next step; expanding it shows
the corresponding copyable commands and 检查并继续. The steps can be collapsed again. An automatic
update failure retains 更新并继续 for retry and 手动更新 as an alternative, without forcing the
steps open. An unknown installation labels each method and asks the user to run only the command
for their original installation method, rather than guessing or suggesting every command is needed.
When connected chats or another update temporarily block maintenance, 检查并继续 remains directly
available as the primary action without opening manual steps. Returning to the window checks again.
No update action opens a website by default. Technical details stay collapsed.
The pending action retains its label; adjacent status text names the long-running step.

Compare against all-projects-conversation.png and states.png, using the existing conversation
recovery card, theme tokens, one primary action, and secondary manual/context actions.

The owner extended this flow to Claude Code on 2026-12-07. Its native installation uses its own
updater; npm, Homebrew (preserving the selected cask channel) and per-user WinGet use their own
package manager. System-wide WinGet and unrecognized/custom installations show manual commands.

The owner separated menu checks from conversation recovery on 2026-12-12. For a disconnected
conversation with its original source available, 检查 {Agent} CLI 更新 compares the selected
installation to its release channel. A new release shows both versions, installation scope,
取消 and 更新 {Agent} CLI. The button stays pending until verification. A current installation
or a completed update shows a dismissible status with the actual local version. Neither case
opens a chat. Returning to the window cannot resume a conversation from this flow. If the release
cannot be determined, offer a recheck and any manual commands, without claiming it is current.
Only the original recovery flow offers 更新并继续.

Command-copy controls follow [copy actions](copy-actions.md): a persistent unbordered icon for each
installation method, with its own label and inline completion or failure feedback.

Recovery cards use the [subtle content surface](subtle-content-surfaces.md), a subtle border, and
space below the card so their instructions stay separate from the transcript. Inner command fields
retain the pane background. The same treatment applies to the conversation's other inline recovery
cards in both themes, following the owner's 2026-12-07 full-window comparison and lighter-colour approval.

The owner's 2026-12-07 spacing refinement gives the expanded steps 12px of padding below the
separator, separates installation groups by 16px, and uses 12px command-field padding. A command
has at least the small copy button's height and centers its text within that minimum; wrapped
commands grow naturally while the copy control stays at the top. Copy-failure feedback can grow
without moving the command down. These values use the existing spacing and control-size roles.

The owner extended one-click updates to the managed Codex standalone release tree on 2026-12-07.
Its installer-owned moving launcher uses the CLI's own `update` command and the existing native
installation label. Success re-resolves the selected CLI, verifies its supported version and
restores the same conversation and draft without a prompt. Failure keeps the matching command
in the in-app manual disclosure; no website opens. Unknown aliases and explicitly overridden
executable paths keep manual recovery.

The owner clarified the update target on 2026-12-12: the menu item and requested-update card
name the CLI explicitly in both languages (更新 {Agent} CLI / Update {Agent} CLI), matching
the installation card and making the local command-line update clear.

The same wording applies to every agent, including Codex. Outdated-CLI and missing-CLI recovery
headings, update-scope descriptions and fallback installation entries also name the CLI explicitly.
Short actions within those cards, such as 更新并继续 / Update and continue, retain their wording.
