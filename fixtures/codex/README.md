Records of real Codex sessions copied with
`cargo xtask fixture` and checked by hand. The layout under each version's `sessions/` matches
`~/.codex/sessions/`, so each version directory stands for a `CODEX_HOME`.

| Version | Recorded with | Source (pinned) | License |
|---|---|---|---|
| 0.118.0 | Codex CLI 0.118.0 (TUI), GPT-5.4: one turn, shell commands, `apply_patch` adding four files and updating one, one patch that failed verification | [empathic/toolpath `crates/toolpath-codex/tests/fixtures/sample-codex-python.jsonl`](https://github.com/empathic/toolpath/blob/0b6405b2f19da51cd45980daccdb05be273d3e9b/crates/toolpath-codex/tests/fixtures/sample-codex-python.jsonl) at `0b6405b` | Apache-2.0, copyright 2025 Empathic, Inc. ([`0.118.0/LICENSE`](0.118.0/LICENSE), [`LICENSE-APACHE-2.0`](LICENSE-APACHE-2.0)) |
| 0.169.0 | Normal CLI seed, one real direct ACP continuation through the bundled adapter; canonical user and inner-command records | [Paired local recording](0.169.0/README.md) | Catch fixture |
| 0.170.0 | `codex exec --json` 0.170.0 in code mode: commands and `apply_patch` (add, update, delete) run as JavaScript; a second turn by `codex exec resume` | [namdang-fdp/why `src-tauri/tests/fixtures/agents/codex/0.170.0/basic-main/transcript.jsonl`](https://github.com/namdang-fdp/why/blob/afa385990603574316a1b9385b2499640a9a0752/src-tauri/tests/fixtures/agents/codex/0.170.0/basic-main/transcript.jsonl) at `afa3859` | MIT OR Apache-2.0, used under MIT, copyright 2026 Đặng Phương Nam ([`0.170.0/LICENSE-MIT`](0.170.0/LICENSE-MIT)) |
| 0.171.0-alpha.13 | Codex Desktop with a clipboard image | [Sanitized local recording](0.171.0-alpha.13/README.md) | Catch fixture |
| 0.177.1 | Response usage with Guardian metadata | [Sanitized local recording](0.177.1/README.md) | Catch fixture |

Changes made to the originals:

- Only some records are kept, one of each kind (`--lines`), and every string over 160 bytes is
  replaced by its length.
- 0.118.0: the user's name, the repository and organization names, its remote and commit, the
  project folder's name and the time zone are replaced (`/Users/user/work/demo`, `py`, `UTC`).
- 0.170.0: the publisher had already replaced instructions, account ids and paths; the first
  prompt is shortened so it survives the 160-byte cut.
- 0.171.0-alpha.13: the sanitizer's long-text placeholder is replaced by the generated envelope
  with neutral content. A synthetic image stands in for the source bytes.
- Each file is named as Codex names rollouts (`rollout-<start>-<thread id>.jsonl`) from its own
  `session_meta`.

No real recording of the oldest rollout format (before `session_meta`, mid-2025) was found with a
license that allows copying it; the adapter reports such files in the source's health instead of
guessing at them.
