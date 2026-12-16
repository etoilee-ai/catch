<img src="apps/website/public/catch.png" width="64" alt="">

# Catch

[简体中文](README.zh-CN.md) · [Website](https://etoilee-ai.github.io/catch/en/) · [Download](https://etoilee-ai.github.io/catch/en/#downloads) · [Markdown and Skill](#markdown-and-skill) · [Try the sample](CONTRIBUTING.md#try-the-sample) · [Privacy](PRIVACY.md) · [Roadmap](ROADMAP.md)

**Keep your chats as Markdown. Let your agent quote them.**

Catch saves local **Claude Code** and **Codex** conversations as Markdown files, organized by project. Search for a phrase, open the original chat, or use the optional **Catch Skill** to have your agent find and cite it. Browsing requires no Catch account or model call.

![Catch showing daily activity and conversation counts for sample projects](docs/design/v1/daily-activity.png)

*The desktop UI with [sample data](fixtures/engine-preview/design/README.md). English and Chinese are available.*

## Try Catch

- **Explore without importing your history.** [Run the fixture preview](CONTRIBUTING.md#try-the-sample) in a browser. Open `PRD.md` in the sample project and follow a recorded change back to the conversation.
- **Use your own history.** [Build the desktop app](CONTRIBUTING.md#run-the-desktop-app) from this checkout. Catch reads local session files and creates an archive. You can turn off Markdown export during setup. See [what stays on disk](PRIVACY.md) before starting.
- **Install Catch.** [Download Catch](https://etoilee-ai.github.io/catch/en/#downloads) for macOS (Apple Silicon or Intel) or Windows x64 (Beta). The Windows installer has no Authenticode signature, so SmartScreen may show an unknown publisher on first install. Catch verifies in-app updates with its own signing key.

## From a file back to a decision

1. **Find the work.** Search for something you asked, or open a project and browse its conversations and documents.
2. **Check the source.** Open a document's recorded changes to see the prompt and jump to the conversation. Catch can only show evidence it has. Manual edits, scripts and shell commands can leave gaps.
3. **Continue.** Resume with the original agent when its session is available. The agent uses your existing login, permissions and billing.

Catch can archive history still on disk at first launch and records it sees afterwards. It cannot recover sessions already gone before import. The archive keeps references to files and selected change evidence. Keep your own backups of the files.

## Markdown and Skill

**We recommend the local Markdown library and the Catch Skill for working with past conversations.** For example, you can ask Codex to pick up a decision you made with Claude Code.

1. Open **Settings → Reuse conversations**. Choose **Read conversation library** to check that the project has Markdown files. Each file contains a conversation.
2. Under **Agent Skill**, install the Skill for the agent you use. It points the agent to the library and its `AGENTS.md` reading guide.
3. In **View examples**, select the project, copy a prompt and paste it into your agent. The prompt includes the project's folders, so you can also try it before installing the Skill.

> What did we decide about the login flow in this project? Cite the original conversation, then tell me what remains open.

Copying a prompt sends nothing. Review it before sending. The library can include archived conversations and hidden projects. An agent may send what it reads to its model.

## Privacy and contributions

Indexing runs locally. You can read the generated Markdown in another editor. In builds configured to send reports, **error diagnostics and usage statistics both default off**. See [Privacy](PRIVACY.md) for settings, background archiving, network access and exclusions.

[Contribute](CONTRIBUTING.md) · [Architecture](docs/ARCHITECTURE.md) · [Report a security concern](SECURITY.md) · [Code of conduct](CODE_OF_CONDUCT.md)

[MIT](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.md)
