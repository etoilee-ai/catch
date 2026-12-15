# catch-query

- Queries over persisted data take `&catch_store::Reader` (ADR-0012). The engine owns mutation
  and recovery. A query returns the underlying store error so the desktop can report it to the
  writer through `BackgroundWriter::read`.
- Keep caller-specific file authorization with its action. This crate owns shared projections and
  their typed results.
- Read project and artifact files through the policy supplied by the engine. Apply it before
  reading a title, README or page on disk (ADR-0011).
