# catch-chat

Native chat (ADR-0006): ACP connections, agent processes and actions on files a conversation
observed.

- The ACP client; shares CLI maintenance and owned process helpers with the external `agent-cli-maintenance` crate (`deny.toml`). `catch-chat` and
  `catch-engine` never depend on each other (`layers.toml`). Read conversation history through
  `catch-query`; native chat decides when to fall back to ACP replay (ADR-0012).
- An ACP session starts its agent only through `process.rs`: the agent runs in a process group
  Catch owns (Unix) or a Job Object (Windows), and closing kills that group or job and waits until
  its exit is confirmed. App updates depend on that confirmation (ADR-0006,
  `BACKEND_EXIT_UNCONFIRMED`). `kill_on_drop(true)` alone is only for a single short-lived child,
  such as the CLI version probe in `launch.rs`.
- A panic in chat code ends that conversation as failed (`runtime_panicked`); one in the protocol
  still gets that cleanup (`panic_as_failure` in `process.rs`). Lock a conversation's state with
  `Live::lock` and the slot and handoff maps with `recover`, never `lock().expect`, so a panic
  cannot take later calls down (`tests/panic.rs`).
- Git runs only the read-only commands of ADR-0006, without the user's environment or global and
  system configuration (`git_without_user_config` in `files.rs`).
- Keep file authorization in each action that reads or reveals a path. Shared preview helpers may
  read bytes after the caller proves scope. The [file-reference preview contract](../../docs/conversation-file-references.md)
  defines the scope and error outcomes for previews of references in message bodies.
- The agents chat offers, and how each is launched, come from the adapters it is given
  (`SourceAdapter::setup`); nothing here names an agent.
