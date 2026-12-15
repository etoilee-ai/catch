# Catch CLI maintenance composition

`catch-maintain` composes Catch's registered adapters and compatibility policy with the Rust
[agent-cli-maintenance](https://github.com/etoilee-ai/agent-cli-maintenance) library. It is a small
terminal tool for inspecting the CLI Catch selects, checking requirements and exercising explicit
maintenance through the same metadata. The desktop embeds the Rust library directly and needs no
maintenance npm package or user-installed Node.js.

```sh
cargo run -q -p catch-maintain -- inspect codex
cargo run -q -p catch-maintain -- plan claude-code
cargo run -q -p catch-maintain -- install-plan codex
cargo run -q -p catch-maintain -- verify codex
```

## Catch policy

`install-plan`, `install`, `update` and `verify` share the adapter's minimum version unless an
explicit `--minimum VERSION` overrides it. Catch currently requires Codex `0.173.0`; Claude Code
has no minimum but must still report a valid version. `--channel-version VERSION` supplies the
caller's known release for the selected channel. Without it, channel freshness remains unknown.

A host that displays `plan` before updating retains its opaque `target_key` and supplies it as
`update --expect-target KEY` with the same environment. A changed target requires a fresh plan
and another explicit user action. Displayed recovery commands are not executable instructions
accepted from the UI. Structured errors expose category, stage and cleanup reason; `detail` is
for display, not classification.

The new path overrides are `AGENT_CLI_CODEX_PATH` and `AGENT_CLI_CLAUDE_PATH`. Catch accepts its
older `CATCH_CODEX_PATH` and `CATCH_CLAUDE_PATH` only when the corresponding new key is absent.
Discovery, maintenance and normal chat startup use the same normalized native environment.

## Login and desktop recovery

`auth-status <agent-id>` checks the selected CLI without reading credentials. An explicit
`login <agent-id>` delegates to the provider's official login flow and verifies authentication.
The terminal tool owns its signal policy; embedded desktop operations instead use explicit
cancellation and Catch's shared shutdown gate.

Catch keeps session admission, user confirmation, plan/operation IDs, progress presentation and
restoration policy. It holds an owned update plan in Rust across confirmation, checks the actual
startup capability after maintenance, and reconnects the original session with its draft intact.
It never sends a prompt automatically. Library cleanup evidence remains sticky in the shared
parent gate across environment/client replacement; new client construction does not prove exit.

## Verification ownership

The library owns installer recipes, integrity checks, supported channels, process cleanup and its
platform/package CI. Refer to its [Rust guide](https://github.com/etoilee-ai/agent-cli-maintenance/blob/v0.5.0/docs/rust.md),
[protocol](https://github.com/etoilee-ai/agent-cli-maintenance/blob/v0.5.0/docs/protocol.md) and
[0.5.0 release validation](https://github.com/etoilee-ai/agent-cli-maintenance/actions/runs/49435411221).
Catch does not duplicate that installation matrix or distribute its npm executable.

Catch's policy/registry consumer tests stay in the ordinary workspace checks:

```sh
cargo test --locked -p catch-maintain
```

They use isolated homes and controlled CLIs, without provider login or live installers. The
[T3 Code pilot](tests/t3-code/README.md) remains a manual integration tool with a separate purpose.
Catch's official-login and original-session/draft restoration acceptance still needs a tester's
record on each platform. The library's CI does not
complete that human interaction.
