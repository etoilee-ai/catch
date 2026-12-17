# Public website

- This package owns the public marketing site. It has no desktop, engine, IPC, session, or account access.
- Generate static `/zh/` and `/en/` pages. Only `/` selects a language from saved choice and browser
  preferences; an explicit language URL always wins. Keep language links usable without JavaScript
  or site storage, and preserve the query and section when switching.
- Chinese and English copy belongs in the typed `src/i18n` tables. Keep both complete, including
  accessible names, demo content, feedback, and metadata.
- The approved reference is in `docs/design/website/`. The illustrative conversations here are
  explicitly labeled marketing demonstrations approved by the owner, never real user data or
  claims of live product output. They must never be imported by the desktop app or CLI.
- Only public repository and release links leave this site, except for the HeyDeer card at
  `#tools` linking directly to `https://heydeer.ai/`. Do not add telemetry, agent execution,
  credentials, remote fonts, or a backend to the website.
- Run `pnpm --filter @catch/website check`, `pnpm --filter @catch/website e2e`, and repository checks
  from the PR skill. Compare Chinese and English at desktop and mobile sizes after visual changes.
