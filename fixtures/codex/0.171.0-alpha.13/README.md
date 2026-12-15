# Codex Desktop clipboard image

Three records from one Codex Desktop 0.171.0-alpha.13 session. The sanitizer selected the
session metadata, the model-facing input, and the canonical user item. The desktop's text
envelope and pairing shape are retained with a neutral prompt, synthetic timestamps and
identifiers, example paths, and a generated one-pixel PNG in place of the real screenshot.

The second rollout contains the session header and one `inter_agent_communication_metadata` record selected
with `cargo xtask fixture` from a local 0.171.0-alpha.13 session recorded on 2026-11-23.
The metadata payload contains only the `trigger_turn` delivery flag, with no user or agent text.

The third rollout selects the header and canonical question-reply item from a local Codex Desktop
0.171.0-alpha.13 session recorded on 2026-11-24. `cargo xtask fixture` sanitized both records;
the question envelope exceeds the sanitizer's 160-byte limit, so its text was restored from that
same record with a neutral question, answer and call ID. Account, session and item identifiers,
repository paths, git metadata, timestamps and ordinals were replaced. The nested JSON encoding
of `questionItemId` and the trailing newline are preserved.

`rollout-format-metadata.jsonl` adds a real session header and eight completed-item subtypes
observed in local Desktop 0.171.0-alpha.13 records on 2026-11-25: reasoning, MCP calls, image
viewing, extension actions, subagent activity, compaction, collaboration and function output.
Selection spans several sessions; it is not a complete history. `cargo xtask fixture` applied
explicit replacements for payload strings, identifiers, paths and timestamps before normal
sanitization. All remaining strings and keys were reviewed. The records intentionally contribute
no prompts or successful file writes; their type vocabulary is reviewed silent metadata.

`session_index.jsonl` selects a real name-index record from a local Desktop
0.171.0-alpha.13 conversation on 2026-11-26, using `cargo xtask fixture`. Its session ID
was replaced with the first fixture conversation's ID and its title with neutral Chinese
text. The three-field structure and recorded timestamp are preserved. This is external
conversation metadata, not a record appended to the rollout.
