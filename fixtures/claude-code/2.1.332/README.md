# Background SDK helper requests

Five real user-role records (original line 3 of each source) from local Claude Code
2.1.332 sessions, inspected on 2026-12-03. Two were recorded on November 30 and three
on December 2. [Claude-Mem 17.1.1](https://github.com/thedotmack/claude-mem/tree/v17.1.1) provides the [Apache-2.0 template](../../../THIRD_PARTY_NOTICES.md). Its `scripts/worker-service.cjs` generates this complete
request template to condense oversized tool output for an observation. Its SDK helper
runs in `.claude-mem/observer-sessions/<numeric id>` with `entrypoint=sdk-cli`,
`promptSource=sdk`, `turnOrigin=sdk` and no explicit human origin.

Each record was copied with `cargo xtask fixture --lines 3`, replacing paths, all
message/session identifiers and the timestamp. After that sanitizer replaced the
long body with a length marker, only the fixed public template was restored from
the source, with its private `<payload>` replaced by a neutral JSON object. No tool
output was retained. All other fields, keys, array positions and numeric values
keep their original structure; every remaining string and key was reviewed.

The five files retain separate session identities. They are excerpts of SDK helper
requests, not complete conversation chains or prompts authored by the user.
