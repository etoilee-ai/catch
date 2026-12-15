---
name: session-fixture
description: Add a sanitized real session file as an adapter fixture — choosing records, running `cargo xtask fixture` to replace homes, emails and long content, reviewing what is left, placing it under fixtures/<agent>/<version>/ and updating the adapter's snapshot. Use when supporting a new agent or agent version, or when a real record broke parsing.
---

# Adding a session fixture

Fixtures are records of real sessions, so adapters are tested on what agents actually write. They
live only under `fixtures/` and are never shipped (PRD NFR-13).

1. Find the session file (Claude Code: `~/.claude/projects/<dir>/<id>.jsonl`, sub-agents under
   `<id>/subagents/`). Note the agent version (the `version` field for Claude Code).
2. Pick the lines that show something new: a record type, a tool, a way the user's words arrive.
   Keep the file small; one of each kind is enough.
3. Copy them with personal data replaced:

   ```sh
   cargo xtask fixture <session.jsonl> fixtures/<agent>/<version>/<same relative path> \
     --lines 1,3,8-12 --replace "<real repo>=example/demo" --replace "<org or session id>=<placeholder>"
   ```

   `--replace` runs first, on every string and key of the original record: use it for anything a
   reader could trace back (repository and company names, organization ids, session URLs) and to
   rewrite prompts as neutral sentences that keep their shape (language, slash command). Then the
   command replaces the home directory, `/Users/<name>`, `/home/<name>`, `C:\Users\<name>` and
   email addresses, and every string over 160 bytes by its length.
4. Read every remaining string before committing. CI runs gitleaks on `fixtures/`, but it only
   finds secrets, not names or private text.
5. Keep the directory layout of the agent's own folder (`projects/<dir>/...` for Claude Code) so
   discovery is tested too, and add a `README.md` saying where the records came from.
6. `INSTA_UPDATE=always cargo nextest run -p catch-adapter-<agent>` and review the snapshot diff:
   what the archive keeps, and which events each record gives.
