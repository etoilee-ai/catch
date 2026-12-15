# Third-party notices

The [MIT license](LICENSE) covers Catch's original work. The materials below retain their own copyright and license terms. Keep the linked notices with the corresponding copies.

## Source and test material

| Material | Source and terms |
| --- | --- |
| Codex 0.118.0 session excerpt | Empathic, Inc., toolpath. [Copyright notice](fixtures/codex/0.118.0/LICENSE) and [Apache 2.0](fixtures/codex/LICENSE-APACHE-2.0). |
| Codex 0.170.0 session excerpt | Đặng Phương Nam, why. [MIT notice](fixtures/codex/0.170.0/LICENSE-MIT). |
| T3 Code integration test patch | T3 Tools Inc. [MIT notice](apps/cli-maintenance/tests/t3-code/T3-LICENSE) and [source revision](apps/cli-maintenance/tests/t3-code/README.md). |
| Noto Sans SC subset in synthetic PDF samples | [SIL Open Font License 1.1 and copyright](fixtures/document-preview/FONT-LICENSE.txt). [Sample generation](fixtures/document-preview/README.md). |
| Claude-Mem 17.1.1 helper prompt | Copyright 2026 Alex Newman. This product includes software developed for the Claude-Mem project. [Upstream notice](https://github.com/thedotmack/claude-mem/blob/v17.1.1/NOTICE) and [Apache License, Version 2.0](fixtures/codex/LICENSE-APACHE-2.0). The [adapter](crates/adapters/claude-code/src/background_tasks.rs) matches the fixed template. The [fixtures](fixtures/claude-code/2.1.332/README.md) substitute neutral payloads and identifiers. |
| Aggregate retrieval and recovery results derived from SWE-chat | [SALT-NLP, SWE-chat](https://huggingface.co/datasets/SALT-NLP/SWE-chat), [Open Data Commons Attribution License 1.0](https://opendatacommons.org/licenses/by/1-0/). See the [method](fixtures/retrieval-eval/README.md) and [results](fixtures/retrieval-eval/summary.md). |

The [Codex fixture notes](fixtures/codex/README.md) document upstream revisions, selected records and redactions. The [design sample](fixtures/engine-preview/design/README.md) reuses record shapes with replacement content. SWE-chat transcripts, manifests, project mappings, annotations and individual results stay outside the distribution. Check the terms of individual contents before further reuse.

## Software in desktop builds

[The bundler](scripts/bundle-agents.ts) stages these components with their license files under the app's agent resources. Versions and source URLs are pinned in the linked manifests.

| Component | Notice supplied with the component |
| --- | --- |
| [Claude Agent ACP](scripts/claude-release.json) | [Apache 2.0](scripts/licenses/claude-agent-LICENSE), copied to `claude-agent-acp-LICENSE` |
| [Codex ACP](scripts/codex-release.json) | Package license extracted to `codex-acp-LICENSE` |
| [Node.js runtime for Codex ACP](scripts/node-release.json) | Node.js and included third-party notices extracted to `codex-node-LICENSE` |

Catch uses [Agent CLI Maintenance](https://github.com/etoilee-ai/agent-cli-maintenance) under its [MIT license](https://github.com/etoilee-ai/agent-cli-maintenance/blob/v0.5.0/LICENSE). The agent CLIs and provider services you use with Catch have separate terms.

## Preparing a distribution

This source inventory does not enumerate every transitive dependency in an installer. Use [Cargo.lock](Cargo.lock), [pnpm-lock.yaml](pnpm-lock.yaml) and the actual target build to identify shipped dependencies. Collect the applicable license texts and attribution notices for the artifacts you distribute. Verify the staged component licenses above for each platform.
