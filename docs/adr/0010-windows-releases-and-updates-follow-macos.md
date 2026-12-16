# ADR-0010: Windows releases and updates follow macOS

- Status: proposed, 2026-11-25

## Context

AGENTS.md requires macOS and Windows to have the same features. Two did not:

- **Updates.** The updater and process plugins, `check_app_update` and the UI's update channel were
  built only for macOS, so a Windows user was never told about a new version.
- **Releases.** The release, nightly, promotion and withdrawal workflows built, signed and published
  only the macOS package. CI built and smoke-tested a Windows NSIS installer, but nothing published
  one and there was no Windows entry in the update feed.

Everything else (sources, browsing, search, native chat, backups, telemetry) is the same code on both
platforms and is tested on both. The macOS application menu is a platform convention, not a feature.

Tauri's updater checks each update against its own minisign signature (`TAURI_SIGNING_PRIVATE_KEY`,
with `CATCH_UPDATER_PUBLIC_KEY` built into the app), not against the operating system's code
signature. An update channel therefore does not depend on a Windows code-signing (Authenticode)
certificate, which Catch does not have yet.

## Decision

Windows has the same updates and releases as macOS:

1. Windows release builds carry the updater, check their channel's feed and offer, download and
   install updates in the app. Installing hands over to the NSIS installer, which ends Catch
   and starts it again.
2. A manual Release dispatch on a checked main commit builds the two macOS targets and,
   by default, Windows x86_64. Each selected platform signs and tests one stable package.
   There is no parallel internal release or separate promotion. The same run automatically
   publishes one GitHub Release once every selected job succeeds.
   Schema 4 candidate manifests bind the exact bytes and smoke evidence to this run, build
   attempt, commit and target. A publication retry must reuse one matching build attempt.
3. GitHub Releases hosts both installers and signed updates. Each stable release includes
   `latest-{{target}}-{{arch}}.json` for each supported platform under `releases/latest/download/`.
   Update URLs pin the repository, tag and architecture. A macOS-only release carries forward
   the current Windows manifest unchanged if Windows has shipped. The Windows update stays
   at the tag that supplied its original bytes. Only explicit first releases may lack a predecessor.
4. The publisher verifies the previous versions tested by the selected builds, uploads into
   a draft, checks every asset's name, size and SHA-256, then publishes it as Latest. A retry
   may complete an identical draft or verify the active release. It cannot replace bytes or
   promote an inactive version. Keep release tags even after withdrawal to reserve their numbers.
5. Withdrawal follows the active macOS predecessor chain to a checked release at or below the
   cutoff, verifies that all served platforms remain available, and moves Latest to that release.
   This leaves historical downloads intact. The next release descends from the restored version,
   so later withdrawals skip withdrawn builds. The public app has no legacy feed fallback.

The one difference left is how the packages are signed, which is not a feature: macOS packages are
signed with a Developer ID and notarized; Windows installers are not Authenticode-signed until Catch
has a certificate. Getting one costs money and is the product owner's decision, with no date set.
Until then:

- A Windows user who downloads the installer in a browser sees SmartScreen's "Windows protected your
  PC" on first run and continues through "More info → Run anyway"; Smart App Control, where it is on,
  may block the installer. The release procedure documents this for whoever publishes a version.
- Updates are still verified by the updater's signature before they install.

When a certificate exists, the Windows release job signs the installer before the updater signs it;
nothing else in the update chain changes.

## Release notes evidence

Both platforms consume the same sealed Markdown notes. The schema-2 release inputs bind their notes,
source SHA, baseline tag, version and source mapping with a digest. Prompt version 3 requires a Simplified Chinese
title and description (`title`, `text`) and an English translation (`titleEn`, `textEn`) for each
shared set of commits. The renderer escapes inline syntax and emphasizes only the titles.
GitHub Releases and older clients display both sections. Updated clients select a section by
interface language at render time, with English as the fallback. Manual notes can opt in with
the [same Markdown headings](../release.md#自动更新说明).

Reruns restore the exact sealed notes. Prompt version 1 retains plain Chinese items and an
optional comparison footer. Version 2 keeps Chinese titles and descriptions. Releases without
commits have no model metadata, so both the original and bilingual empty summaries are valid.
The updater feed still uses one Markdown string.

## Consequences

- No macOS-only feature may be added: "macOS and Windows have the same features" holds without an
  exception.
- A change to the release flow covers both platforms in the same pull request.
- Until the installer is signed, first installs on Windows need the user to get past SmartScreen,
  and some antivirus products may flag the installer.
