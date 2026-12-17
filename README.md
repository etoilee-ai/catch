<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/design/website/wordmark-dark.png">
    <img src="docs/design/website/wordmark-light.png" width="144" alt="Catch">
  </picture>
</p>

<h1 align="center">Switch agents. Keep&nbsp;going.</h1>

<p align="center">
  Let Codex pick up where Claude Code left off, with the original conversation to back it up.<br>
  Catch saves chats as local Markdown files by project, so you or your agent can look them up.
</p>

<p align="center">
  <strong><a href="https://etoilee-ai.github.io/catch/en/#downloads">Download Catch</a></strong> &nbsp; macOS&nbsp;·&nbsp;Windows&nbsp;x64&nbsp;Beta &nbsp; <a href="https://etoilee-ai.github.io/catch/en/#find">Interactive&nbsp;demo</a>&nbsp;·&nbsp;<a href="README.zh-CN.md">简体中文</a>
</p>

<p align="center">
  <a href="https://etoilee-ai.github.io/catch/en/#agents">
    <picture>
      <source media="(max-width: 620px)" srcset="docs/design/website/handoff-en-mobile.webp">
      <img src="docs/design/website/handoff-en.webp" width="100%" alt="Poster Studio example. Search for “Start designing” across both agents. Codex cites Download.md, line 11, to confirm that sign-in is required only on download.">
    </picture>
  </a>
</p>

<p align="center">
  Screenshots &nbsp; <a href="apps/website/public/screens/en-search.webp">Search</a>&nbsp;·&nbsp;<a href="apps/website/public/screens/en-conversation.webp">Conversations</a>&nbsp;·&nbsp;<a href="apps/website/public/screens/en-files.webp">Sources</a>
</p>

## Quick start

1. **[Download Catch](https://etoilee-ai.github.io/catch/en/#downloads) and open it.** Catch groups chats already on your computer by project. By default, it exports each chat to a local Markdown file. To turn off export during setup, expand **Manage data**.
2. **Find the original conversation.** Search for something you said and open a result. Try searching for “Start designing” in the [interactive demo](https://etoilee-ai.github.io/catch/en/#find). Did you agree to require sign-in at the first click or at download?
3. **Pick up the work.** If the original session is available, select **Continue** to resume it with the same agent. You can also [continue with another agent](#continue-with-another-agent).

<details>
<summary>Installing on macOS or Windows</summary>

On your Mac, check About This Mac to choose Apple Silicon or Intel. The Windows x64 beta installer has no Authenticode signature. SmartScreen may show an unknown publisher on first install. Catch verifies in-app updates separately.

</details>

## Continue with another agent

Found the conversation? Hand the sign-in rule you agreed on with Claude Code to Codex. Make sure the Codex CLI is installed and you’re signed in.

1. Open the conversation. In the menu next to **Continue**, select **Continue with another agent**.
2. Choose Codex, edit the context you want to share and add an instruction like “Update the ‘Start designing’ button to follow yesterday’s decision.”
3. Select **Redact and preview**. Check the final message and working directory before selecting **Send and start**.

<a name="markdown-and-skill"></a>

## Ask an agent to verify a decision

Not sure which chat has the answer? Ask Codex to check the project’s conversation library. The Skill is optional.

1. Go to **Settings → Reuse conversations → Read conversation library**. Check that the project has Markdown files.
2. Open **View examples**, select the project and copy **Revisit key decisions**.
3. Paste the prompt into Codex. Keep the project paths and reading instructions. Replace only the question.

> Does “Start designing” require sign-in? Quote my decision with Claude Code, check for later changes, and cite the filename and line. Tell me if you can’t find evidence. Don’t change code yet.

In the [handoff demo](https://etoilee-ai.github.io/catch/en/#agents), select **Download.md · Line 11** to check the original message that Codex quotes.

For regular use, install **Catch Skill** under **Reuse conversations → Agent Skill**. It tells your agent where to find the library and how to follow its `AGENTS.md` reading guide.

## Privacy and limits

- Browsing and search run locally without a Catch account or model calls. Diagnostics and usage statistics default off. [Privacy and data](PRIVACY.md)
- Copying a prompt sends nothing. Check the scope before sending it. The library can include archived chats and hidden projects. Your agent may send what it reads to its model using your existing login, permissions and billing.
- Catch cannot recover chats deleted before import. Manual edits, scripts and shell commands can leave gaps. Catch keeps file references and selected change evidence. Keep your own backups of the original files.

## More tools

- [**Agent Doctor**](https://etoilee-ai.github.io/agent-cli-maintenance/) · Check which copy of Claude Code or Codex CLI your terminal runs after an update.
- [**OpenHoot**](https://github.com/etoilee-ai/openhoot) · Hold Right Option to dictate offline or double-tap to give your agent a task by voice (macOS 15+).
- [**HeyDeer**](https://heydeer.ai/) · Automatically review GitHub pull requests before merging. Free for open source projects.

## Development and contributions

Catch uses the [Agent CLI Maintenance SDK](https://github.com/etoilee-ai/agent-cli-maintenance) to check and update Claude Code and Codex CLI on your computer.

[Try the desktop UI with isolated sample data](CONTRIBUTING.md#try-the-sample) · [Build from source](CONTRIBUTING.md#run-the-desktop-app) · [Contribute](CONTRIBUTING.md) · [Architecture](docs/ARCHITECTURE.md) · [Roadmap](ROADMAP.md)

[Report a security concern](SECURITY.md) · [Code of conduct](CODE_OF_CONDUCT.md) · [MIT license](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.md)
