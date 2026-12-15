# Contributing to Catch

You can report a bug, improve the documentation or submit a patch in English or Chinese.
[中文开发指南](docs/development.zh-CN.md) · [Code of conduct](CODE_OF_CONDUCT.md) · [Security reports](SECURITY.md)

## Before you share anything

Use a small invented example or a [repository fixture](fixtures/engine-preview/design/README.md).
Keep real session logs, databases, Markdown libraries, diagnostics IDs, account details and private paths out of public issues and pull requests. Check screenshots and diffs too. For a suspected disclosure, use the private route in [SECURITY.md](SECURITY.md).

Search existing issues first. For a new agent, describe the local file format and link to public documentation. For a change to storage, permissions or defaults, describe the impact on existing users before starting a large patch.

## Prerequisites

Clone your fork and work from the repository root. Install [rustup](https://rustup.rs/), Node.js 22.18 or newer and pnpm 10.28.0. On Windows use the MSVC toolchain. For the desktop app install [Tauri's platform prerequisites](https://v2.tauri.app/start/prerequisites/), including Xcode Command Line Tools on macOS or C++ Build Tools and WebView2 on Windows.

```sh
cargo --version
pnpm install --frozen-lockfile
```

Rustup selects the [pinned toolchain](rust-toolchain.toml). The pnpm prepare script enables the repository's [Git hooks](.githooks) for this clone.

## Try the sample

Start the development server with a temporary store and an isolated sample home. No agent account is needed.

```sh
cargo run -p catch-dev-server -- --fixture fixtures/engine-preview/design.json --port 4180 --now 2026-11-17T16:38:00+08:00
```

In a second terminal at the repository root, start the UI and open the URL it prints.

```sh
pnpm --filter @catch/desktop-ui dev:engine
```

Try opening the files view, selecting the PRD and following a recorded change back to its conversation. Stop both servers with Ctrl+C. For a terminal-only check with an isolated profile, run this test instead.

```sh
cargo test -p catch-cli --test sync_search sync_then_search_finds_the_users_words
```

## Run the desktop app

```sh
pnpm dev
```

This reads your **real local agent history** into the development profile. Review [Privacy](PRIVACY.md) first.
The first run downloads pinned adapters and a Node.js runtime. If that download fails you can still browse. Run `pnpm agents:bundle` when connected, then restart the app. Continuing a conversation needs the corresponding CLI and account. Never use a personal profile in a test.

## Test the CLI from source

Use these commands to check indexing, search and line attribution during development. They read your local sessions and use the development profile. Quit the development app before syncing to release the writer lock.

```sh
cargo run -p catch-cli -- sync
cargo run -p catch-cli -- search "login"
cargo run -p catch-cli -- --json artifacts
cargo run -p catch-cli -- file README.md --lines 1-10
```

Replace the query, path and line range with your own. Several conversations can match the same lines. Verify matches against the original messages. A search with no matches exits with code 1. For everyday agent use, see [Markdown and Skill](README.md#markdown-and-skill).

## Submit a change

1. Branch from the latest upstream `main`. Use your fork as the push destination. If `origin` points to your fork, fetch the source repository as `upstream` and use `upstream/main` as the check baseline below.
2. Read [AGENTS.md](AGENTS.md), the instructions near the code and the [architecture map](docs/ARCHITECTURE.md). The [repository workflows](.agents/skills) cover new agents, fixtures, desktop commands, design and pull requests.
3. Keep the patch focused. For a bug, reproduce it with a failing assertion before changing the implementation. Use [isolated tests](docs/testing.md). For visual changes include a design comparison using sample data.
4. Run the checks below. Explain the user impact, what you tested and anything still unverified in your PR. Maintainers squash merge after one approval and a passing **CI ok**.

### Checks

Install the additional Rust tools once. For a branch based on `origin/main`, run the following.

```sh
cargo install --locked cargo-deny cargo-nextest cargo-shear@1.11.0
pnpm check:local
```

Run after committing. Use `--base upstream/main` for a fork, `--plan` to preview the selection
or `--full` to force workspace and desktop UI checks. See [local checks](docs/testing.md#local-checks).
CI selects its own checks from the entire pull request.

For desktop flows see [browser tests](docs/testing.md). For website changes see [the website guide](apps/website/README.md). Release signing credentials are unnecessary for normal development.

By submitting a contribution you agree to license your own changes under the [MIT license](LICENSE). Preserve third-party notices and identify the source and terms of any material you reuse.
