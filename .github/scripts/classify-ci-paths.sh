#!/usr/bin/env bash
set -euo pipefail

write_profile() {
  printf 'profile=%s\nui=%s\nformats=%s\nmacos=%s\nfull-webkit=%s\nmacos-package-smoke=%s\nwebsite=%s\n' \
    "$1" "$2" "$3" "$4" "$5" "$6" "${website:-true}" >> "$GITHUB_OUTPUT"
}

if ! git rev-parse --verify --quiet "${BASE_REF:-}^{commit}" >/dev/null; then
  write_profile full true true true true true
  exit 0
fi

# Only normal pushes to main can narrow the daily checks. Divergent history
# cannot establish what entered main since the previous tip.
main_push=false
if [[ $GITHUB_EVENT_NAME == push && ${GITHUB_REF:-} == refs/heads/main ]]; then
  if ! git merge-base --is-ancestor "$BASE_REF" HEAD; then
    write_profile full true true true true true
    exit 0
  fi
  main_push=true
fi

paths_file=$(mktemp)
trap 'rm -f -- "$paths_file"' EXIT
# Include both paths of a rename so moving an input into docs still checks its removal.
if [[ $GITHUB_EVENT_NAME == pull_request ]]; then
  comparison=(diff "$BASE_REF"...HEAD)
elif [[ $main_push == true ]]; then
  # A migration can be added and removed between two green builds.
  comparison=(log --first-parent --diff-merges=first-parent --format= "$BASE_REF"..HEAD)
else
  comparison=(diff "$BASE_REF" HEAD)
fi
if ! git "${comparison[@]}" --no-renames --name-only -z -- > "$paths_file"; then
  # Missing history or a merge base must never turn into a skipped website check.
  write_profile full true true true true true
  exit 0
fi
mapfile -d '' -t changed < "$paths_file"
printf 'Changed: %q\n' "${changed[@]}"

if (( ${#changed[@]} == 0 )); then
  if [[ $GITHUB_EVENT_NAME == pull_request ]]; then
    write_profile full true false true true true
  else
    write_profile full true true true true true
  fi
  exit 0
fi

# A developer command can change without changing install, build or runtime inputs.
# Compare the actual manifests in git. Missing or invalid manifests stay on full CI.
local_commands_only() {
  local before after
  before=$(git show "$BASE_REF:package.json") || return 1
  after=$(git show HEAD:package.json) || return 1
  jq -en --argjson before "$before" --argjson after "$after" '
    def normalize:
      if .scripts["check:local"] == "node scripts/local-check/run.ts"
      then del(.scripts["check:local"]) else . end |
      .scripts.lint |= rtrimstr(" && node --test scripts/local-check/plan.test.ts");
    ($before | normalize) == ($after | normalize)
  ' >/dev/null
}

tools=false
website=false
ui=false
linux=false
full=false
formats=false
macos=false
full_webkit=false
macos_package_smoke=false
# Check both trees so removing platform-specific code also gets native coverage.
platform='target_(abi|arch|endian|env|family|feature|has_atomic|os|pointer_width|vendor)|(^|[^[:alnum:]_])(windows|unix)[[:space:]]*([,)]|$)|std[[:space:]]*::[[:space:]]*os'
platform+='|(^|[^[:alnum:]_])(arch|ARCH|x86(_64)?|aarch64|arm64|CARGO_CFG_TARGET_(ARCH|FEATURE)|is_(aarch64|x86)_feature_detected)([^[:alnum:]_]|$)'
platform+='|(^|[^[:alnum:]_])(global_|naked_)?asm[[:space:]]*!'
for path in "${changed[@]}"; do
  case "$path" in
    CONTRIBUTING.md|CONTRIBUTING.zh-CN.md) continue ;;
    scripts/local-check/*.ts|scripts/check-size.ts) tools=true; continue ;;
    package.json)
      if local_commands_only; then tools=true; continue; fi
      ;;
  esac
  # The root install reads every workspace manifest and can execute its lifecycle scripts.
  case "$path" in
    package.json|apps/desktop/ui/package.json|apps/website/package.json|packages/*/package.json|\
    pnpm-lock.yaml|pnpm-workspace.yaml|.npmrc|.pnpmfile.cjs|\
    .github/workflows/ci.yml|.github/workflows/website.yml|.github/workflows/daily-regression.yml|\
    .github/scripts/classify-ci-paths.sh|.github/scripts/test-classify-ci-paths.sh|\
    .github/scripts/test-ci-gate.sh)
      website=true
      if [[ $main_push == true ]]; then formats=true; fi
      ;;
  esac
  if [[ $path == apps/website/* ]]; then
    website=true
    continue
  fi
  case "$path" in
    */AGENTS.md|*/CLAUDE.md|apps/desktop/src-tauri/tests/*) ;;
    # Installed-app checks cover the native shell, startup, recovery, signing and bundled inputs.
    .github/workflows/ci.yml|.github/workflows/macos-package-smoke.yml|\
    .github/scripts/classify-ci-paths.sh|.github/scripts/find-verified-pr-run.sh|\
    apps/desktop/src-tauri/*|apps/desktop/ui/vite.config.ts|apps/desktop/ui/package.json|\
    apps/desktop/ui/src/main.tsx|apps/desktop/ui/src/app/ui-health*|apps/desktop/ui/src/app/recovery-text.ts|\
    apps/desktop/ui/src/app/QuitConfirm*|apps/desktop/ui/src/features/settings/useAppUpdates.ts|\
    crates/engine/src/folders.rs|crates/engine/src/health.rs|crates/engine/src/instance.rs|\
    crates/engine/src/runtime_log.rs|crates/engine/src/runtime_log/*|\
    Cargo.toml|Cargo.lock|rust-toolchain.toml|.cargo/*|pnpm-lock.yaml|pnpm-workspace.yaml|package.json|\
    scripts/tauri.mjs|scripts/build-channel.mjs|scripts/bundle-agents.ts|scripts/download.ts|scripts/*-release.json|scripts/licenses/*|\
    scripts/bundle-cli.ts|scripts/cli-command.ts|\
    scripts/dev-launch.mjs|scripts/dev-signing*|scripts/sign-macos*.sh|scripts/macos-entitlements/*|scripts/release.mjs|\
    scripts/release-promotion/feed.ts|scripts/release-promotion/minisign.ts|scripts/release-promotion/targets.ts|\
    scripts/release-smoke/agent*|scripts/release-smoke/codex-cli.cjs|scripts/release-smoke/app.ts|scripts/release-smoke/cli.ts|scripts/release-smoke/fixtures.ts|scripts/release-smoke/package.ts|\
    scripts/release-smoke/previous.ts|scripts/release-smoke/run.ts)
      macos_package_smoke=true
      full=true
      macos=true
      full_webkit=true
      ;;
  esac

  # Notes beside the recorded sessions and task sets, which no test or preview reads. Any other
  # fixture file, Markdown included, can be data that one reads.
  if [[ $path =~ ^fixtures/((claude-code|codex)/[^/]+|codex|document-preview|retrieval-eval)/README\.md$ ]]; then
    continue
  fi
  case "$path" in
    fixtures/*) ;;
    docs/ARCHITECTURE.md) linux=true; continue ;;
    README.md|docs/*.md|AGENTS.md|CLAUDE.md|*/AGENTS.md|*/CLAUDE.md|.agents/skills/*/SKILL.md) continue ;;
  esac

  case "$path" in
    scripts/agent-format/*|scripts/claude-release.json|scripts/codex-release.json|scripts/node-release.json|\
    crates/adapters/*|crates/source/*|crates/registry/*|crates/domain/*|crates/chat/Cargo.toml|\
    fixtures/*|xtask/*|Cargo.toml|Cargo.lock|rust-toolchain.toml|.cargo/*|.github/workflows/*)
      formats=true
      ;;
  esac

  if [[ $GITHUB_EVENT_NAME != pull_request ]]; then
    # The recording workflow type-checks all scripts. Fall back to both checks
    # for new top-level inputs outside the known source and documentation trees.
    case "$path" in
      scripts/*.ts|scripts/tsconfig.json) formats=true ;;
      apps/*|crates/*|docs/*|fixtures/*|packages/*|scripts/*|xtask/*|.github/*|.cargo/*|.agents/*|\
      Cargo.toml|Cargo.lock|rust-toolchain.toml) ;;
      *) website=true; formats=true ;;
    esac
    # Only known desktop frontend files can join documentation in skipping native tests.
    # Still check them against the platform and IPC rules below. Even portable Rust and
    # build configuration changes need macOS on main.
    case "$path" in
      apps/desktop/ui/src/*.ts|apps/desktop/ui/src/*.tsx|apps/desktop/ui/src/*.css|\
      apps/desktop/ui/e2e-engine/*.ts|apps/desktop/ui/tests/*.ts|apps/desktop/ui/tests/*.tsx|\
      apps/desktop/ui/tests/stylesheets-exceptions.json|apps/desktop/ui/scripts/*-screens.ts|\
      apps/desktop/ui/scripts/screen-*.ts|apps/desktop/ui/scripts/plain-diff-catalogs.ts|scripts/function-size/exceptions.json) ;;
      *) macos=true; continue ;;
    esac
  fi

  case "$path" in
    # Build, platform, and real IPC inputs get desktop tests and WebKit on macOS.
    .github/workflows/ci.yml|.github/workflows/engine-flows.yml|.github/scripts/main-ci-base.sh|\
    .github/scripts/classify-ci-paths.sh|.github/scripts/find-verified-pr-run.sh|\
    Cargo.toml|Cargo.lock|rust-toolchain.toml|.cargo/*|*/Cargo.toml|*/build.rs|\
    apps/desktop/src-tauri/*|apps/desktop/ui/vite.config.ts|apps/desktop/ui/package.json|\
    pnpm-lock.yaml|pnpm-workspace.yaml|package.json|packages/bindings/*|\
    crates/chat/src/process*.rs|crates/chat/src/launch.rs|crates/engine/src/resume/*|crates/engine/src/watch.rs|\
    scripts/tauri.mjs|scripts/build-channel.mjs|scripts/bundle-agents.ts|scripts/download.ts|scripts/*-release.json|\
    scripts/bundle-cli.ts|scripts/cli-command.ts|\
    scripts/dev-launch.mjs|scripts/dev-signing*|scripts/sign-macos-release.sh|scripts/release.mjs|\
    scripts/release-smoke/run.ts|\
    apps/desktop/ui/src/api/*|apps/desktop/ui/src/main.tsx|\
    apps/desktop/ui/src/lib/platform.ts|apps/desktop/ui/src/lib/theme*.ts|apps/desktop/ui/src/app/ui-health*|\
    apps/desktop/ui/src/features/settings/Diagnostics.tsx|\
    apps/desktop/ui/src/features/settings/useAppUpdates.ts|\
    apps/desktop/ui/e2e-engine/content/background-refresh.spec.ts)
      full=true
      macos=true
      full_webkit=true
      ;;
    # Protected-folder flows only exercise the real platform boundary on macOS.
    apps/desktop/ui/e2e-engine/design/project-grouping.spec.ts|apps/desktop/ui/src/widgets/FolderAccess.tsx|\
    apps/desktop/ui/src/widgets/GroupingNotices.tsx|apps/desktop/ui/src/features/settings/ProtectedFolders.tsx|\
    apps/desktop/ui/src/features/home/FolderItem.tsx)
      ui=true
      full_webkit=true
      ;;
    apps/desktop/ui/src/*.ts|apps/desktop/ui/src/*.tsx|apps/desktop/ui/src/*.css|\
    apps/desktop/ui/e2e-engine/*.ts|apps/desktop/ui/tests/*.ts|apps/desktop/ui/tests/*.tsx|\
    apps/desktop/ui/tests/stylesheets-exceptions.json|apps/desktop/ui/scripts/*-screens.ts|\
    apps/desktop/ui/scripts/screen-*.ts|apps/desktop/ui/scripts/plain-diff-catalogs.ts|\
    apps/desktop/ui/tsconfig.json|apps/desktop/ui/tsconfig.node.json|apps/desktop/ui/.dependency-cruiser.cjs|\
    scripts/function-size/exceptions.json)
      ui=true
      ;;
    crates/store/src/schema.rs|crates/store/src/schema/*|crates/engine/src/writer/recovery.rs|\
    crates/engine/src/recovery.rs|crates/engine/src/background_archive.rs|crates/engine/src/background_archive/*|\
    crates/store/migrations/*|crates/store/src/recover*|crates/store/src/purge.rs)
      macos=true
      full=true
      full_webkit=true
      ;;
    crates/*/src/*.rs|crates/*/tests/*.rs|apps/cli/src/*.rs|apps/cli/tests/*.rs|apps/dev-server/src/*.rs|apps/dev-server/tests/*.rs)
      linux=true
      ;;
    *)
      full=true
      ;;
  esac
  # Platform-specific Rust gets the native macOS tests; what the WebView renders does not change.
  if [[ $path == *.rs && $macos == false ]]; then
    if git grep -En "$platform" "$BASE_REF" HEAD -- ":(literal)$path"; then
      full=true
      macos=true
    else
      # git grep returns one when there are no matches.
      [[ $? == 1 ]] || exit 1
    fi
  fi
done

if [[ $GITHUB_EVENT_NAME != pull_request && $main_push != true ]]; then
  website=true
  write_profile full true true true true "$macos_package_smoke"
  exit 0
fi
if [[ $main_push == true && ( $ui == true || $macos == true || $linux == true || $full == true || $formats == true ) ]]; then
  write_profile full true "$formats" "$macos" true "$macos_package_smoke"
  exit 0
fi

if [[ $full == true ]]; then
  write_profile full true "$formats" "$macos" "$full_webkit" "$macos_package_smoke"
elif [[ $linux == true ]]; then
  write_profile linux "$ui" "$formats" false "$full_webkit" false
elif [[ $ui == true ]]; then
  write_profile ui true false false "$full_webkit" false
elif [[ $tools == true ]]; then
  write_profile tools false false false false false
elif [[ $website == true ]]; then
  write_profile website false false false false false
else
  write_profile docs false false false false false
fi
