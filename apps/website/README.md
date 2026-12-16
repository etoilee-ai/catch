# Catch website

The public bilingual marketing site, built with Astro and TypeScript into static HTML. It is
independent of the desktop app, local sessions, Rust, IPC, accounts, and the installer pipeline.
Its visual baseline and the owner's decisions are recorded in [the design notes](../../docs/design/website/README.md).

## Development

From the repository root, using its pinned pnpm and shared lockfile:

```sh
pnpm install --frozen-lockfile
pnpm --filter @catch/website dev
pnpm --filter @catch/website check
pnpm --filter @catch/website e2e
```

Development and preview use `http://127.0.0.1:4871/catch/`. `check` runs Astro/TypeScript diagnostics,
translation and search tests, and the production build. Browser tests build isolated source-only, cross-platform and Mac-only sites on ports 4871, 4872 and 4897. They exercise
language routing and persistence, storage denial, demo search, tabs, downloads, no-JavaScript reading,
and mobile overflow in Chromium and WebKit. Install the browsers once with
`pnpm --filter @catch/website exec playwright install chromium webkit`.

Astro can background servers when invoked by a coding agent. `--ignore-lock` keeps the preview
server in the foreground for the test runner. Set `ASTRO_TELEMETRY_DISABLED=1` when build-tool
telemetry should be disabled. The public website itself sends no telemetry.

## Languages

- `/catch/zh/` and `/catch/en/` are complete static pages with the matching `lang`, metadata, and copy.
- `/catch/` chooses the explicit preference saved by the language switch, then the first supported
  browser language, with English as the fallback. All `zh-*` variants select Chinese.
- An explicit language URL is never redirected. The language switch preserves query and fragment.
- Storage is optional. Without JavaScript, `/catch/` offers language links and both translated pages
  remain readable. Automatic browser-language selection needs JavaScript on this static host.

## GitHub Pages

The [public site](https://etoilee-ai.github.io/catch/) uses the project path `/catch/`.
Select GitHub Actions as the Pages source and set the repository variable `CATCH_PAGES=true`.
Configure the release variables below in the same place.
[Catch Pages](../../.github/workflows/pages.yml) builds on relevant pushes to `main`.
It runs the shared website check, uploads only `apps/website/dist`, and deploys via the
`github-pages` environment. Only the deployment job receives Pages and OIDC write permissions.
After changing variables, run `gh workflow run pages.yml --ref main` to rebuild.

`CI ok` requires the website job for site changes, shared installation inputs and website CI changes
on PRs and main. Merge groups and pushes without a reliable comparison always run it.
`daily-regression.yml` also runs the full site checks and browser tests daily and on manual dispatch.
Website-only PRs run lightweight repository and website checks. Mixed or shared build/configuration
changes retain the existing native checks. Source-language changes must include the English translation.

## Downloads

Primary links detect the visitor's system locally. macOS uses explicit 64-bit User-Agent Client
Hints when available; a reduced `Intel Mac` user agent is never treated as proof of an Intel chip.
Without reliable hints, the only chooser asks for Apple Silicon or Intel. Mobile (including iPad
in desktop mode), unknown systems, unavailable packages, and disabled JavaScript lead to the static
`#downloads` list. Ordinary links and modified clicks remain usable. Windows is advertised only
when the selected release has a Windows installer; older platform builds are never substituted.

By default the site links to the source repository and its Releases page. Set
`PUBLIC_CATCH_VERSION` at build time to a published stable version (three numbers without a
`v` prefix). Set `PUBLIC_CATCH_WINDOWS=false` for macOS only. Pages defaults to macOS only until you explicitly set `PUBLIC_CATCH_WINDOWS=true`.
The tag and filenames follow [the release download URLs](../../scripts/release-promotion/feed-address.ts).
Clear the version to remove all direct installer links.

Before deploying the site, check the tag and withdrawal status against the platform
feeds and [release instructions](../../docs/release.md). Verify each selected asset downloads
without signing in. A prepared URL does not mean a package has been published. If a release
is withdrawn, replace or remove the website selection and redeploy.

The website does not query GitHub or updater feeds at build or visit time, require credentials,
collect device information remotely, or upload an installer. The header and closing section provide platform-aware downloads.
The footer links to the full list. Without a release the navigation and hero link to the source and the closing
section links to the sample guide. The Skill example links to the matching Markdown conversation
and the setup instructions in the localized README.
