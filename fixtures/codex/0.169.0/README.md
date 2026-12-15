# Codex 0.169.0 native source fixture

Eighteen records from a new disposable session recorded on 2026-11-25: a normal CLI seed and
one direct ACP resume through Catch's pinned adapter. Both canonical UserMessage and
CommandExecution records accompany model response items, so authored input and inner tools
are represented without interpreting injected model context as user speech.

IDs, project paths and URLs share the paired capture's neutral replacement map. The standard
`cargo xtask fixture` sanitizer replaces strings over 160 bytes; outer orchestration input
and one output block are length markers, not evidence of full-command/long-output fidelity.
Short file/stderr output and final Markdown remain intact. Paired requests/updates/responses,
selection, versions, hashes and limitations are in
[`conversation-content/paired`](../../conversation-content/paired/capture/README.md).
This capture is direct protocol evidence; native App GUI acceptance is separate.
