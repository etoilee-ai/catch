# Conversation content regression corpus

These files are test-only. `manifest.json` names every input and its provenance; expected files
contain the semantic entry fields, retained full detail and independently specified copy text.
Only temporary entry IDs are excluded. Source-record timestamps remain strict facts; recorded
runtime seed entries retain them, while live entries without provider time have `at: null`.
No file in this directory ships in Catch.

The history cases select unchanged lines of existing sanitized real sessions, with the source
README and license linked in the manifest. Tests copy only those lines into an isolated source
home, import through the actual registry/engine, read original history and then remove that test
copy to verify archive fallback. `timestampLines` independently maps each logical row to its raw
source record's RFC3339 timestamp; source and archive must retain that exact millisecond value.
The original repository fixtures are never changed or deleted.

The `controlled-sdk` cases deliberately exercise explicit text blocks, long Unicode output,
literal JSON, structured/mixed content and unknown objects through the typed SDK. They are not
ACP traffic recorded from a native session and are not paired with the real CLI cases.

`copy_text` is a readable-output expectation, not automatically the serialized `detail`. For
known text arrays it contains the complete text bodies. `full_texts`, when present, lists the
individual bodies expected in the full viewer. Literal text, mixed and unknown structures keep
their full raw representation. An unavailable archived output has `copy_text: null`.

The contract and update process are in [conversation-content.md](../../docs/conversation-content.md).
A new real paired case must identify the same session and capture on both source and ACP sides,
record CLI/adapter versions and sanitization replacements, and be reviewed for personal data.
The fixture sanitizer's long-text replacement is not evidence of complete long-output fidelity.

The real paired cases under `paired/` refer to a single authoritative source fixture in each
agent/version tree. Their capture versions, raw hashes, exact record/frame selections, sanitization
policy and relocation map are in `paired/capture/`. Requests and responses, rather than a fabricated
user echo or hand-written completion event, delimit load and the continued turn. `manifest.pairs`
lists the shared message/tool mappings and every permitted representation difference; both
origins still have strict entry/detail/full/copy expectations. Archive output unavailability is
verified separately. Native App interaction results are not inferred from these protocol fixtures.
