#!/usr/bin/env bash
set -euo pipefail

classifier=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/classify-ci-paths.sh
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
git init -q "$scratch/repo"
cd "$scratch/repo"
git config user.name "CI path tests"
git config user.email "ci-paths@example.invalid"

commit() {
  git add -A
  git commit -qm "$1"
}

expect() {
  local event=$1
  local profile=$2 ui=$3 formats=$4 macos=$5
  local full_webkit=${6:-$macos}
  local package_smoke=${7:-false}
  local website=${8:-false}
  if [[ $event == merge_group ]]; then website=true; fi
  local output="$scratch/outputs"
  : > "$output"
  GITHUB_EVENT_NAME="$event" BASE_REF="$base" GITHUB_OUTPUT="$output" bash "$classifier"
  diff -u <(printf 'profile=%s\nui=%s\nformats=%s\nmacos=%s\nfull-webkit=%s\nmacos-package-smoke=%s\nwebsite=%s\n' \
    "$profile" "$ui" "$formats" "$macos" "$full_webkit" "$package_smoke" "$website" | sort) <(sort "$output")
}

export GITHUB_REF=refs/heads/main
mkdir -p crates/adapters crates/domain/src crates/engine/src apps/desktop/ui/src/features docs .agents/skills/pr
touch crates/domain/src/old.rs
printf '%s\n' '#[cfg(target_os = "macos")]' > crates/adapters/native.rs
commit base
base=$(git rev-parse HEAD)

# Without a usable comparison, select the complete package checks.
expect pull_request full true false true true true true
expect push full true true true true true true
base=unavailable
expect pull_request full true true true true true true
expect push full true true true true true true
expect merge_group full true true true true true true
base=$(git rev-parse HEAD)

touch README.md crates/adapters/AGENTS.md apps/desktop/CLAUDE.md docs/guide.md .agents/skills/pr/SKILL.md
commit guidance
expect pull_request docs false false false
expect push docs false false false
expect merge_group full true true true
base=$(git rev-parse HEAD)

# A website-only edit needs website validation without native app builds.
mkdir -p apps/website/src/pages
touch apps/website/src/pages/index.astro
commit website
expect pull_request website false false false false false true
expect push website false false false false false true
base=$(git rev-parse HEAD)
printf '%s\n' '// web change' >> apps/website/src/pages/index.astro
mkdir -p apps/desktop/ui/src
touch apps/desktop/ui/src/WebsiteNeighbor.ts
commit mixed-website-and-desktop
expect pull_request ui true false false false false true
base=$(git rev-parse HEAD)

for path in fixtures/claude-code/2.1.325/README.md fixtures/codex/README.md fixtures/codex/0.169.0/README.md \
  fixtures/document-preview/README.md fixtures/retrieval-eval/README.md; do
  mkdir -p -- "$(dirname -- "$path")"
  touch -- "$path"
  commit "fixture notes"
  expect pull_request docs false false false
  base=$(git rev-parse HEAD)
done

# Markdown the sessions or the engine preview hold is fixture data.
for path in fixtures/claude-code/2.1.325/projects/demo/README.md fixtures/engine-preview/design/home/catch/README.md \
  fixtures/retrieval-eval/pilot-candidates.md; do
  mkdir -p -- "$(dirname -- "$path")"
  touch -- "$path"
  commit "fixture data"
  expect pull_request full true true false
  base=$(git rev-parse HEAD)
done

touch docs/ARCHITECTURE.md
commit architecture
expect pull_request linux false false false
expect push full true false false true
base=$(git rev-parse HEAD)

mkdir -p apps/desktop/ui/scripts apps/desktop/ui/src/app apps/desktop/ui/src/features/projects/conversation
touch apps/desktop/ui/src/features/projects/conversation/RequestCard.tsx
touch apps/desktop/ui/src/app/App.tsx apps/desktop/ui/scripts/conversation-screens.ts
touch 'apps/desktop/ui/src/features/new view.tsx' docs/another-guide.md
commit frontend
expect pull_request ui true false false
expect push full true false false true
expect merge_group full true true true
GITHUB_REF=refs/heads/other expect push full true true true true false true
base=$(git rev-parse HEAD)

# Main only narrows native tests for known frontend and documentation inputs.
mkdir -p apps/desktop/ui/tests apps/desktop/ui/e2e-engine/design scripts/function-size
touch apps/desktop/ui/tests/Library.test.tsx apps/desktop/ui/e2e-engine/design/reader.spec.ts
touch apps/desktop/ui/src/features/Reader.css scripts/function-size/exceptions.json
commit "frontend tests and styles"
expect push full true false false true
base=$(git rev-parse HEAD)
touch apps/desktop/ui/tsconfig.json
commit "frontend build settings"
expect pull_request ui true false false
expect push full true false true
base=$(git rev-parse HEAD)
touch apps/desktop/ui/src/unknown.bin
commit "unknown input within UI"
expect push full true false true
base=$(git rev-parse HEAD)

touch apps/desktop/ui/src/features/projects/conversation/useTranscriptVirtualizer.ts
commit transcript-scroll
expect pull_request ui true false false
base=$(git rev-parse HEAD)

mkdir -p apps/desktop/ui/src/features/prompts apps/desktop/ui/e2e-engine/content
touch apps/desktop/ui/src/features/projects/conversation/ChatComposer.tsx apps/desktop/ui/src/features/prompts/PromptsPage.tsx
touch apps/desktop/ui/e2e-engine/content/transcript-scroll.spec.ts
commit "composer and prompts interactions"
expect pull_request ui true false false
base=$(git rev-parse HEAD)

for file in PierreDiff.tsx fileDiffModel.ts; do
  touch "apps/desktop/ui/src/features/projects/conversation/$file"
  commit "diff rendering"
  expect pull_request ui true false false
  base=$(git rev-parse HEAD)
done

mkdir -p apps/desktop/ui/src/shared
for file in PierreFile.tsx PlainFilePreview.tsx PlainFilePreview.css pierreTheme.ts; do
  touch "apps/desktop/ui/src/shared/$file"
  commit "file preview rendering"
  expect pull_request ui true false false
  base=$(git rev-parse HEAD)
done

mkdir -p apps/desktop/ui/src/widgets
for file in FileTextPreview.tsx FileTextPreview.css; do
  touch "apps/desktop/ui/src/widgets/$file"
  commit "file preview interaction"
  expect pull_request ui true false false
  base=$(git rev-parse HEAD)
done

mkdir -p apps/desktop/ui/e2e-engine/design apps/desktop/ui/src/features/settings apps/desktop/ui/src/features/home
for file in e2e-engine/design/project-grouping.spec.ts src/widgets/FolderAccess.tsx src/widgets/GroupingNotices.tsx \
  src/features/settings/ProtectedFolders.tsx src/features/home/FolderItem.tsx; do
  touch "apps/desktop/ui/$file"
  commit "folder access flow"
  expect pull_request ui true false false true
  base=$(git rev-parse HEAD)
done

mkdir -p apps/desktop/ui/e2e-engine/support
touch apps/desktop/ui/e2e-engine/support/settle.ts
commit "settling before WebKit clicks"
expect pull_request ui true false false
base=$(git rev-parse HEAD)

# Pure frontend interactions get PR smoke coverage and both full browser suites on main.
for path in \
  apps/desktop/ui/src/shared/keyboard.ts \
  apps/desktop/ui/src/features/projects/conversation/ConversationFind.tsx \
  apps/desktop/ui/src/features/projects/board/ProjectTree.tsx \
  apps/desktop/ui/src/features/projects/board/Splitter.tsx \
  apps/desktop/ui/src/features/projects/board/useBoardEscape.ts \
  apps/desktop/ui/e2e-engine/design/keyboard.spec.ts \
  apps/desktop/ui/e2e-engine/content/conversation-navigation.spec.ts; do
  mkdir -p -- "$(dirname -- "$path")"
  printf 'interaction\n' > "$path"
  commit "frontend interaction"
  expect pull_request ui true false false
  expect push full true false false true
  expect merge_group full true true true
  base=$(git rev-parse HEAD)

  # Git sorts Cargo.lock before these paths and Rust after them; selection must only accumulate.
  for native in Cargo.lock crates/engine/src/native.rs apps/desktop/ui/src/api/tauri.ts \
    packages/bindings/src/index.ts apps/desktop/ui/vite.config.ts scripts/bundle-cli.ts; do
    mkdir -p -- "$(dirname -- "$native")"
    printf 'interaction edit\n' >> "$path"
    printf '#[cfg(target_os = "macos")]\n' >> "$native"
    commit "mixed native and interaction"
    if [[ $native == Cargo.lock ]]; then
      expect pull_request full true true true true true
      expect push full true true true true true
    elif [[ $native == crates/engine/src/native.rs ]]; then
      expect pull_request full true false true false
      expect push full true false true
    elif [[ $native == scripts/bundle-cli.ts ]]; then
      expect pull_request full true false true true true
      expect push full true true true true true
    elif [[ $native == apps/desktop/ui/vite.config.ts ]]; then
      expect pull_request full true false true true true
      expect push full true false true true true
    else
      expect pull_request full true false true true
      expect push full true false true
    fi
    base=$(git rev-parse HEAD)
  done

  git mv -- "$path" docs/old-interaction.md
  commit "move interaction into docs"
  expect pull_request ui true false false
  base=$(git rev-parse HEAD)
  git mv -- docs/old-interaction.md "$path"
  commit "move interaction out of docs"
  expect pull_request ui true false false
  base=$(git rev-parse HEAD)
  git rm -q -- "$path"
  commit "delete interaction"
  expect pull_request ui true false false
  expect push full true false false true
  base=$(git rev-parse HEAD)
done

git rm -q Cargo.lock crates/engine/src/native.rs apps/desktop/ui/src/api/tauri.ts \
  packages/bindings/src/index.ts apps/desktop/ui/vite.config.ts scripts/bundle-cli.ts
commit "remove mixed native inputs"
expect pull_request full true true true true true
base=$(git rev-parse HEAD)

# Adjacent integration and platform paths retain their native coverage.
for path in apps/desktop/ui/e2e-engine/content/background-refresh.spec.ts \
  apps/desktop/ui/src/lib/theme.ts apps/desktop/ui/src/app/ui-health.ts; do
  mkdir -p -- "$(dirname -- "$path")"
  touch -- "$path"
  commit "native integration boundary"
  if [[ $path == apps/desktop/ui/src/app/ui-health.ts ]]; then
    expect pull_request full true false true true true
  else
    expect pull_request full true false true true
  fi
  base=$(git rev-parse HEAD)
done

mkdir -p crates/engine/src
touch crates/engine/src/attention.rs
commit portable
expect pull_request linux false false false
expect push full true false true
base=$(git rev-parse HEAD)

git rm -q crates/domain/src/old.rs
touch apps/desktop/ui/src/features/another.ts
commit "portable deletion and frontend"
expect pull_request linux true true false
expect push full true true true
base=$(git rev-parse HEAD)

printf '%s\n' '#[cfg(any(unix, target_os = "windows"))]' > crates/engine/src/attention.rs
commit "platform-specific portable module"
expect pull_request full true false true false
base=$(git rev-parse HEAD)

: > crates/engine/src/attention.rs
commit "remove platform-specific code"
expect pull_request full true false true false
base=$(git rev-parse HEAD)

printf '%s\n' 'use std::env::consts::{ARCH, OS};' > crates/engine/src/attention.rs
commit "use architecture-specific code in a portable module"
expect pull_request full true false true false
base=$(git rev-parse HEAD)

: > crates/engine/src/attention.rs
commit "remove architecture-specific code"
expect pull_request full true false true false
base=$(git rev-parse HEAD)

git mv crates/adapters/native.rs apps/desktop/ui/src/features/native.ts
commit "native code moved into a frontend path"
expect pull_request full true true true false
expect push full true true true
base=$(git rev-parse HEAD)

for path in \
  .github/workflows/ci.yml \
  .github/workflows/windows-validation.yml \
  Cargo.toml \
  apps/desktop/ui/src/lib/platform.ts \
  apps/desktop/ui/src/api/tauri.ts \
  apps/desktop/ui/src/main.tsx \
  apps/desktop/ui/src/features/settings/useAppUpdates.ts \
  apps/desktop/ui/vite.config.ts \
  apps/desktop/src-tauri/tauri.conf.json \
  apps/desktop/src-tauri/tests/content_security.rs \
  .github/workflows/macos-package-smoke.yml \
  crates/engine/src/runtime_log.rs \
  scripts/release-smoke/app.ts \
  scripts/release-smoke/agents.ts \
  scripts/release-smoke/agent-package.ts \
  scripts/release-smoke/codex-cli.cjs \
  scripts/sign-macos-agents.sh \
  scripts/macos-entitlements/bun.plist \
  crates/domain/build.rs \
  crates/chat/Cargo.toml \
  crates/engine/src/resume/launcher.rs \
  .github/workflows/engine-flows.yml \
  .github/scripts/main-ci-base.sh \
  crates/store/src/recovery.rs \
  crates/engine/src/background_archive.rs \
  crates/store/migrations/next.sql \
  crates/store/Cargo.toml \
  fixtures/AGENTS.md \
  packages/bindings/src/index.ts \
  pnpm-lock.yaml \
  scripts/build-windows-release.ts \
  scripts/release.mjs \
  scripts/release-promotion/feed.ts \
  scripts/release-promotion/minisign.ts \
  scripts/release-promotion/targets.ts \
  scripts/release-smoke/windows.ts \
  unknown.txt; do
  mkdir -p -- "$(dirname -- "$path")"
  touch -- "$path"
  commit "$path"
  case "$path" in
    .github/workflows/*|Cargo.toml|crates/chat/Cargo.toml|crates/domain/*|fixtures/*) formats=true ;;
    *) formats=false ;;
  esac
  case "$path" in
    .github/workflows/windows-validation.yml|scripts/build-windows-release.ts|\
    scripts/release-smoke/windows.ts|fixtures/AGENTS.md|unknown.txt) macos=false ;;
    *) macos=true ;;
  esac
  case "$path" in
    .github/workflows/ci.yml|.github/workflows/macos-package-smoke.yml|Cargo.toml|\
    apps/desktop/ui/src/main.tsx|apps/desktop/ui/src/features/settings/useAppUpdates.ts|\
    apps/desktop/ui/vite.config.ts|apps/desktop/src-tauri/tauri.conf.json|\
    crates/engine/src/runtime_log.rs|pnpm-lock.yaml|scripts/release.mjs|scripts/release-smoke/app.ts|\
    scripts/release-smoke/agent*|scripts/release-smoke/codex-cli.cjs|\
    scripts/sign-macos-agents.sh|scripts/macos-entitlements/*|\
    scripts/release-promotion/feed.ts|scripts/release-promotion/minisign.ts|scripts/release-promotion/targets.ts)
      package_smoke=true ;;
    *) package_smoke=false ;;
  esac
  case "$path" in
    .github/workflows/ci.yml|pnpm-lock.yaml) website=true ;;
    *) website=false ;;
  esac
  expect pull_request full true "$formats" "$macos" "$macos" "$package_smoke" "$website"
  case "$path" in
    unknown.txt) formats=true; website=true ;;
    pnpm-lock.yaml|scripts/*.ts) formats=true ;;
  esac
  expect push full true "$formats" true true "$package_smoke" "$website"
  expect merge_group full true true true true "$package_smoke"
  base=$(git rev-parse HEAD)
done

# A rename out of the shell still selects checks for the code removed from its original path.
git mv apps/desktop/src-tauri/tauri.conf.json docs/old-tauri-config.md
commit "move packaged configuration into docs"
expect pull_request full true false true true true
expect push full true false true true true
expect merge_group full true true true true true

base=$(git rev-parse HEAD)
# Shared install inputs and the website's CI selection must not depend on the desktop profile.
for path in package.json apps/desktop/ui/package.json apps/website/package.json packages/bindings/package.json \
  pnpm-workspace.yaml .npmrc .pnpmfile.cjs \
  .github/workflows/website.yml .github/workflows/daily-regression.yml .github/scripts/classify-ci-paths.sh \
  .github/scripts/test-classify-ci-paths.sh .github/scripts/test-ci-gate.sh; do
  mkdir -p -- "$(dirname -- "$path")"
  touch -- "$path"
  commit "$path"
  output="$scratch/outputs"
  : > "$output"
  GITHUB_EVENT_NAME=pull_request BASE_REF="$base" GITHUB_OUTPUT="$output" bash "$classifier"
  grep -qx 'website=true' "$output"
  : > "$output"
  GITHUB_EVENT_NAME=push BASE_REF="$base" GITHUB_OUTPUT="$output" bash "$classifier"
  grep -qx 'website=true' "$output"
  grep -qx 'formats=true' "$output"
  base=$(git rev-parse HEAD)
done

# A mixed push can span multiple commits. Both ends of a rename count.
for path in scripts/agent-format/contract.json scripts/tsconfig.json crates/registry/src/lib.rs \
  crates/adapters/example.rs scripts/agent-format/record.ts .github/workflows/agent-format-drift.yml; do
  mkdir -p -- "$(dirname -- "$path")"
  touch -- "$path"
  commit "$path"
  expect push full true true true
  base=$(git rev-parse HEAD)
done
git mv scripts/agent-format/contract.json docs/old-contract.md
commit "remove format pins"
expect push full true true true
touch 'apps/website/src/both changes.ts'
commit "also change website"
expect push full true true true true false true
base=$(git rev-parse HEAD)

# A full desktop profile still needs the website when both change.
printf 'website change\n' >> apps/website/src/pages/index.astro
printf 'desktop change\n' >> apps/desktop/src-tauri/tests/content_security.rs
commit "mixed website and native changes"
expect pull_request full true false true true false true
expect push full true false true true false true
base=$(git rev-parse HEAD)

# Removing a shared install input must retain website coverage.
git mv .npmrc docs/old-npm-config.md
commit "move shared install configuration into docs"
expect pull_request full true false false false false true
base=$(git rev-parse HEAD)

# Both sides of renames count, including paths with spaces; deletion still selects the website.
git mv apps/website/src/pages/index.astro 'docs/old website.md'
commit "move website into docs"
expect pull_request website false false false false false true
expect push website false false false false false true
base=$(git rev-parse HEAD)
git mv 'docs/old website.md' 'apps/website/src/pages/new page.astro'
commit "move docs into website"
expect pull_request website false false false false false true
expect push website false false false false false true
base=$(git rev-parse HEAD)
git rm -q 'apps/website/src/pages/new page.astro'
commit "remove website page"
expect pull_request website false false false false false true
expect push website false false false false false true

# Valid commits without a common ancestor cannot establish a PR's input set.
base=$(git rev-parse HEAD)
git checkout -q --orphan unrelated
git rm -qrf .
printf 'unrelated\n' > README.md
commit "unrelated history"
expect pull_request full true true true true true true
expect push full true true true true true true
