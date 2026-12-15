# Codex Desktop 0.169.1 attached chat

The session_meta record comes from a real macOS Codex Desktop side chat that was opened without
sending a question. It names the same thread as id/session_id, has thread_source=user and
attached_thread=true, and references inherited parent history through history_base. It must not be
classified as an ordinary independent fork solely because thread_source is user.

Selected with `cargo xtask fixture --lines 1`. User/account/thread/window IDs, project and output
paths, repository URL and commit are placeholders; the instruction body is length-only. The
attached flag, paginated-history shape and recorded CLI version are unchanged.
