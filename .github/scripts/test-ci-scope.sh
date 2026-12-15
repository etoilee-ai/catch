#!/usr/bin/env bash
set -euo pipefail

scripts=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
git init -q "$scratch/repo"
cd "$scratch/repo"
git config user.name "CI scope tests"
git config user.email "ci-scope@example.invalid"
export GITHUB_OUTPUT="$scratch/outputs" GITHUB_REF=refs/heads/main GITHUB_REPOSITORY=test/repo
export BASE_REF
commit() {
  git add -A
  git commit -qm "$1"
}

expect() {
  local event=$1 profile=$2
  : > "$GITHUB_OUTPUT"
  GITHUB_EVENT_NAME="$event" bash "$scripts/classify-ci-paths.sh"
  grep -qx "profile=$profile" "$GITHUB_OUTPUT" || { cat "$GITHUB_OUTPUT"; exit 1; }
  if [[ $profile == tools ]]; then
    if grep -q '=true$' "$GITHUB_OUTPUT"; then cat "$GITHUB_OUTPUT"; exit 1; fi
  fi
}

echo '{"scripts":{"lint":"run-checks","prepare":"prepare"}}' > package.json
commit base
export GITHUB_EVENT_NAME=push GITHUB_SHA
GITHUB_SHA=$(git rev-parse HEAD)
# Replacing a placeholder branch with an independent root has no usable before SHA.
base=$(BASE_REF='' bash "$scripts/main-ci-base.sh")
[[ -z $base ]]
BASE_REF=$base expect push full
grep -qx 'macos-package-smoke=true' "$GITHUB_OUTPUT"
BASE_REF=$(git rev-parse HEAD)
mkdir -p scripts/local-check
touch scripts/check-size.ts scripts/local-check/run.ts CONTRIBUTING.md
echo '{"scripts":{"lint":"run-checks && node --test scripts/local-check/plan.test.ts","prepare":"prepare","check:local":"node scripts/local-check/run.ts"}}' > package.json
commit local-tools
GITHUB_SHA=$(git rev-parse HEAD)
if BASE_REF='' bash "$scripts/main-ci-base.sh"; then exit 1; fi
expect pull_request tools
expect push tools
expect merge_group full
for extra in '"dependencies":{"x":"1"}' '"packageManager":"pnpm@9.0.0"'; do
  printf '{"scripts":{"lint":"run-checks","prepare":"prepare"},%s}\n' "$extra" > package.json
  commit shared-input
  expect pull_request full
  grep -qx 'macos-package-smoke=true' "$GITHUB_OUTPUT"
done
echo '{"scripts":{"lint":"run-checks","prepare":"other"}}' > package.json
commit lifecycle
expect pull_request full
git restore --source="$BASE_REF" package.json
mkdir -p apps/desktop/ui/src
touch apps/desktop/ui/src/Button.tsx
commit mixed
expect pull_request ui
expect push full

# A queued main run can be replaced by the next push. Include the skipped UI change.
previous=$(git rev-parse HEAD)
validated=$(git rev-parse HEAD^)
touch README.md
commit docs
export BASE_REF=$previous GITHUB_EVENT_NAME=push GITHUB_SHA=$(git rev-parse HEAD)
export PATH="$scratch:$PATH" VALIDATED=$validated
cat > "$scratch/gh" <<'MOCK'
#!/usr/bin/env bash
set -eu
prefix='api repos/test/repo/actions/workflows/ci.yml/runs?event=push&branch=main&status=success&per_page=100&page='
[[ $* == "$prefix"1 || $* == "$prefix"2 ]]
case ${HISTORY:-} in
  outage) exit 1 ;;
  malformed) echo '{}'; exit ;;
  empty) echo '{"workflow_runs":[]}'; exit ;;
  paged)
    if [[ $* == "$prefix"1 ]]; then
      jq -n --arg sha "$GITHUB_SHA" '{workflow_runs:[range(100) | {event:"push",head_branch:"main",status:"completed",conclusion:"success",path:".github/workflows/ci.yml",head_sha:$sha}]}'
      exit
    fi ;;
esac
jq -n --arg sha "$VALIDATED" --arg extra "${EXTRA:-}" '{workflow_runs:[$sha,$extra] | map(select(. != "") | {event:"push",head_branch:"main",status:"completed",conclusion:"success",path:".github/workflows/ci.yml",head_sha:.})}'
MOCK
chmod +x "$scratch/gh"
[[ $(bash "$scripts/main-ci-base.sh") == "$validated" ]]
[[ $(EXTRA=$previous bash "$scripts/main-ci-base.sh") == "$previous" ]]
[[ $(VALIDATED=$previous bash "$scripts/main-ci-base.sh") == "$previous" ]]
[[ $(HISTORY=paged bash "$scripts/main-ci-base.sh") == "$validated" ]]
# A repository can pin a verified push if its Actions history expires.
export CATCH_CI_CHECKPOINT=$validated
[[ $(HISTORY=empty bash "$scripts/main-ci-base.sh") == "$validated" ]]
for history in outage malformed; do
  if HISTORY=$history bash "$scripts/main-ci-base.sh"; then exit 1; fi
done
for invalid in "$GITHUB_SHA" bad ""; do
  if HISTORY=empty CATCH_CI_CHECKPOINT="$invalid" bash "$scripts/main-ci-base.sh"; then exit 1; fi
done
unset CATCH_CI_CHECKPOINT
BASE_REF=$validated expect push full
for invalid in "$GITHUB_SHA" bad ""; do
  if VALIDATED="$invalid" bash "$scripts/main-ci-base.sh"; then exit 1; fi
done
BASE_REF='' expect push full
grep -qx 'macos-package-smoke=true' "$GITHUB_OUTPUT"

for path in apps/desktop/ui/tests/support/virtualizer.ts apps/desktop/ui/tests/renderApp.tsx \
  apps/desktop/ui/tests/stylesheets-exceptions.json apps/desktop/ui/scripts/screen-navigation.ts \
  apps/desktop/ui/scripts/plain-diff-catalogs.ts; do
  BASE_REF=$(git rev-parse HEAD)
  mkdir -p "$(dirname "$path")"
  touch "$path"
  commit "frontend check input"
  expect pull_request ui
  expect push full
  grep -qx 'full-webkit=true' "$GITHUB_OUTPUT"
  grep -qx 'macos=false' "$GITHUB_OUTPUT"
done

for path in crates/store/src/schema.rs crates/engine/src/writer/recovery.rs; do
  BASE_REF=$(git rev-parse HEAD)
  mkdir -p "$(dirname "$path")"
  touch "$path"
  commit "migration or recovery implementation"
  expect pull_request full
  grep -qx 'macos=true' "$GITHUB_OUTPUT"
  grep -qx 'full-webkit=true' "$GITHUB_OUTPUT"
done

# Each intermediate tip can have shipped a database, even if its CI never started.
printf '%s\n' '#!/usr/bin/env bash' 'echo "$*"' > "$scratch/cargo"
chmod +x "$scratch/cargo"
validated=$(git rev-parse HEAD)
mkdir -p crates/store/migrations/archive
migration=crates/store/migrations/archive/001.sql
echo 'SELECT 1;' > "$migration"
commit add
introduced=$(git rev-parse HEAD)
echo 'SELECT 2;' > "$migration"
commit edit
BASE_REF=$(git rev-parse HEAD)
echo 'notes' >> README.md
commit notes
# Losing evidence cannot turn a docs push into a new successful baseline.
if VALIDATED_BASE='' bash "$scripts/check-workspace.sh"; then exit 1; fi
[[ $(VALIDATED_BASE='' BASE_REF='' bash "$scripts/check-workspace.sh") == 'xtask check' ]]
for event in pull_request merge_group; do
  [[ $(GITHUB_EVENT_NAME=$event VALIDATED_BASE='' bash "$scripts/check-workspace.sh") == "xtask check --base $BASE_REF" ]]
done
for base in "$validated" "$BASE_REF"; do
  expected="xtask check --base $BASE_REF"
  if [[ $base == "$validated" ]]; then
    expected+=$'\n'"xtask check --base $validated --only migrations --only parse-versions --only lines"
    expected+=$'\n'"xtask pending-migrations $introduced"
    expected+=$'\n'"xtask check --base $introduced --only parse-versions --only lines"
  fi
  [[ $(VALIDATED_BASE=$base bash "$scripts/check-workspace.sh") == "$expected" ]]
done
# A repair PR must exercise the same pending version before merge.
mkdir -p crates/store/tests
pending_tree=$(git rev-parse "$introduced:crates/store/migrations")
current_tree=$(git rev-parse "HEAD:crates/store/migrations")
target="crates/store/tests/repair_${pending_tree}_${current_tree}.rs"
touch "$target"
commit "propose compatibility tests"
for event in pull_request merge_group; do
  expected="xtask check --base $BASE_REF"$'\n'"xtask verify-repair $introduced HEAD"
  [[ $(GITHUB_EVENT_NAME=$event VALIDATED_BASE='' bash "$scripts/check-workspace.sh") == "$expected" ]]
done
# A bad intermediate version must stop the job, even when both endpoints pass.
edited=$BASE_REF
export REJECT=$introduced
printf '%s\n' '[[ $3 != "$REJECT" ]] || exit 1' >> "$scratch/cargo"
if GITHUB_EVENT_NAME=pull_request VALIDATED_BASE='' bash "$scripts/check-workspace.sh"; then exit 1; fi
if VALIDATED_BASE=$validated bash "$scripts/check-workspace.sh" 2>"$scratch/error"; then exit 1; fi
grep -Fq "$introduced" "$scratch/error"
grep -Fq 'docs/testing.md#conflicting-migrations' "$scratch/error"
repair=$(git rev-parse HEAD)
git rm -q "$target" "$migration"
commit delete
BASE_REF=$validated expect push full
grep -qx 'macos=true' "$GITHUB_OUTPUT"

# Existing tests keep their original tree pair after a later migration.
export REJECT=none
git switch -q --detach "$repair"
echo 'SELECT 3;' > crates/store/migrations/archive/002.sql
commit append
BASE_REF=$(git rev-parse HEAD)
echo '// import change' > "$target"
commit maintain
expected="xtask check --base $BASE_REF"$'\n'"xtask verify-repair $introduced $edited"
[[ $(GITHUB_EVENT_NAME=pull_request VALIDATED_BASE='' bash "$scripts/check-workspace.sh") == "$expected" ]]
