# Claude Code 2.1.358

`projects/example-demo/call-started.jsonl` is line 25 of the main session from the
2027-01-01 offline recording of the official npm CLI, using `scripts/agent-format`
with Claude Code 2.1.358 and Codex 0.180.0. The scripted model runs inside the
network-disabled recording container; no personal session or model service is used.
`cargo xtask fixture` replaced the session and prompt IDs and the temporary file path.
The tool ID and file content are synthetic recorder values.

The record precedes the first successful `Write` under `acceptEdits`. It carries
the tool input and references to the prompt and previous row, but no `uuid`,
`parentUuid` or `message`. The same tool ID and input occur in the subsequent
assistant `tool_use`; the following user `tool_result` carries the successful
file-write fact. Starting a call alone establishes neither a conversation turn
nor a successful write. Catch treats this off-chain record as silent metadata.

The existing archive reducer strips its tool name, input and auxiliary IDs while
retaining the structural skeleton, session ID and timestamp. The fixture snapshot
and format-health test cover raw/archive agreement and absence from history. The
complete recording, rather than this excerpt, is checked against the scripted
prompts, replies, writes and the official SDK reader.
