<h1 align="center"><img src="apps/website/public/catch.png" width="42" height="42" align="absmiddle" alt=""> Catch</h1>

<p align="center">
  <strong>Switch agents. Keep the context.</strong><br>
  Plan a feature with Claude Code. Ask Codex to find the original decision and write the code.
</p>

<p align="center">
  <strong><a href="https://etoilee-ai.github.io/catch/en/#downloads">Download Catch</a></strong> &nbsp; macOS · Windows x64 Beta
</p>

<p align="center">
  <a href="https://etoilee-ai.github.io/catch/en/">
    <picture>
      <source media="(prefers-reduced-motion: no-preference)" srcset="docs/design/website/handoff-en-demo.webp">
      <img src="docs/design/website/handoff-en.webp" width="100%" alt="Poster editor example. Yesterday you told Claude Code to ask for sign-in only on download. Today Codex cites that chat and makes the start button open the editor directly.">
    </picture>
  </a>
</p>

<p align="center">
  <a href="https://etoilee-ai.github.io/catch/en/">Interactive demo</a> &nbsp;·&nbsp; <a href="#markdown-and-skill">Set up Catch Skill</a> &nbsp;·&nbsp; <a href="PRIVACY.md">Privacy</a> &nbsp;·&nbsp; <a href="README.zh-CN.md">简体中文</a>
</p>

## Should “Start designing” open a sign-in page?

Yesterday you and Claude Code worked out when to ask people to sign in to your poster editor. Today Codex is building the homepage. How do you bring that decision into the new chat?

Catch saves chats from both agents as **local Markdown files** organized by project. Search them yourself or ask your agent to look something up.

| What you remember | How to find the decision |
| --- | --- |
| A phrase about downloading | Type “download” in the [search demo](https://etoilee-ai.github.io/catch/en/#find) and open the original chat. |
| A change to the homepage copy | Follow the file’s recorded changes to see why you dropped “Sign up now”. |
| Just the topic | Ask Codex to cite the sign-in rule and check the source before changing the button. |

## Install and find your first conversation

1. [Download Catch](https://etoilee-ai.github.io/catch/en/#downloads) for macOS (Apple Silicon or Intel) or Windows x64 (Beta).
2. Open Catch and let it organize existing chats by project. By default, Catch saves a local Markdown file for each chat. To turn off export during setup, expand **Manage data**.
3. Search for something you said and open the result. When the original session is available, you can resume it with the same agent.

The Windows installer has no Authenticode signature. SmartScreen may show an unknown publisher on first install. Catch verifies in-app updates with its own signing key.

## Markdown and Skill

1. Open **Settings → Reuse conversations → Read conversation library**. Check that the project has Markdown files. You can read them in your favorite editor.
2. In **View examples**, select the project and copy a prompt into your agent. Keep the project folders in the prompt and replace the question with yours.
3. For regular use, install **Catch Skill** under **Agent Skill**. It shows your agent where to find the library and how to follow its `AGENTS.md` reading guide.

> When did we decide to require sign-in? Quote the original chat with the filename and line number, then update “Start designing” accordingly. If you can’t find the decision, leave the button as it is.

Copying a prompt sends nothing. Review it before sending. The library can include archived chats and hidden projects. Your agent may send what it reads to its model using your existing login, permissions and billing.

## Privacy and limits

- Browse and search locally without a Catch account or a model call. Diagnostics and usage statistics default off. [Storage, background archiving and exclusions](PRIVACY.md)
- Catch can archive sessions still on disk at first launch and records it sees afterwards. It cannot recover conversations deleted before import.
- Manual edits, scripts and shell commands can leave gaps. Catch keeps file references and selected change evidence. Keep your own backups of the original files.

## Development and contributions

[Try the desktop UI with isolated sample data](CONTRIBUTING.md#try-the-sample) · [Build from source](CONTRIBUTING.md#run-the-desktop-app) · [Contribute](CONTRIBUTING.md) · [Architecture](docs/ARCHITECTURE.md) · [Roadmap](ROADMAP.md)

[Report a security concern](SECURITY.md) · [Code of conduct](CODE_OF_CONDUCT.md) · [MIT license](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.md)
