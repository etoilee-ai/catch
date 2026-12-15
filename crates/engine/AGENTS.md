# catch-engine

- The engine is synchronous (ADR-0001 §2): no async runtime, ACP or agent processes; native chat is
  `catch-chat`, and the two never depend on each other (`layers.toml`). Share plain types through
  `catch-domain` and source contracts through `catch-source`; the desktop composes the use cases.
- The background writer (`writer`) is the only loop that holds the writer lock in a running app.
  Apps start it and implement its `Shell`; they keep no queue, thread or timer of their own.
- A change the user makes reaches the store only through `BackgroundWriter::submit` →
  `Engine::edit`. Put edit operations on the `Edit<'_>` provided there. Queries over stored data
  take `&Reader`. Route desktop store queries through
  `BackgroundWriter::read` so storage failures that indicate damage reach the writer for recovery.
- Decide whether a store error stops the writer with `StoreError::is_terminal()`
  (`EngineError::is_terminal()`); never list the variants again.
- The writer announces a written change only after what readers derive from it (adapters, watch)
  follows it, and on every path out of the step that wrote it, failures included.
- A sync step that writes something the app shows changes rows through `Writer`, so
  `SyncReport::changed` sees it; it does not rewrite unchanged rows on every sync.
- Desktop and CLI use the engine's sync and backup rules (ADR-0008). An ordinary sync keeps
  quarantine in place. Retrying quarantined files requires explicit user intent. Report backup
  failure separately after a successful sync.
