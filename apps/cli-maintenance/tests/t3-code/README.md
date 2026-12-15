# T3 Code pilot

This is a local integration against [T3 Code d6af543](https://github.com/pingdotgg/t3code/tree/d6af543d8fe027daae8034d1edc6daa10ba3768b) for Catch #503. The patch opts the external Codex driver's default `codex` command into the Catch JSON CLI. The pilot covers the standalone layout on Linux x64. T3 Code has not adopted or reviewed the integration upstream.

## Results

| Case | What T3 launches before → after | Lower-priority copy | State delivered to T3 settings |
| --- | --- | --- | --- |
| Official standalone installer and updater | `<home>/.local/bin/codex`, 0.173.0 → 0.174.0 | 0.173.0 → 0.173.0 | `succeeded` |
| Updater exits 0 after writing to the other copy | Same launcher, 0.173.0 → 0.173.0 | 0.173.0 → 0.174.0 | `failed`, with the selected path, actual and expected versions, and steps to update that launcher or change PATH and refresh |

When the moving launcher switches releases between T3's initial plan and fresh resolution, T3 asks the user to refresh and starts zero updaters. Another case makes the release-channel endpoint return 503. T3 refuses the update with a retry message, both versions stay at 0.173.0 and the updater invocation count is zero. The pilot requires a verified channel version and passes the reference rechecked after running work drains.

The tests invoke T3's `CodexDriver` and `ProviderMaintenanceRunner.updateProvider`. Its registry test double stores the settings state and refreshes the installed version using T3's own Codex process probe. Each test starts both executables again after the update attempt. The release-channel HTTP response is fixed for the test. The wrong-copy case uses two local executables and only one successful updater invocation. The default test also uses local executables for the normal path. The live variant below replaces the selected copy and its updater with OpenAI's release. The test runs at the server boundary and does not open the GUI or a model session.

## Repeat

From a clean Catch checkout on Linux x64 with Rust, Git, Node 26.14.0 and pnpm 12.26.0:

```sh
cargo build --locked -p catch-maintain
export T3_CATCH_MAINTAIN="$PWD/target/debug/catch-maintain"
pilot="$PWD/apps/cli-maintenance/tests/t3-code/pilot.patch"
trial=$(mktemp -d)
git -C "$trial" init -q
git -C "$trial" fetch -q --depth=1 https://github.com/pingdotgg/t3code.git d6af543d8fe027daae8034d1edc6daa10ba3768b
git -C "$trial" checkout -q --detach FETCH_HEAD
git -C "$trial" apply --check "$pilot" && git -C "$trial" apply "$pilot"
cd "$trial"
pnpm --filter 't3...' --filter '@t3tools/monorepo' --filter '@t3tools/scripts...' install --frozen-lockfile --ignore-scripts
cd apps/server
pnpm exec vp test run src/provider/Drivers/CodexDriver.test.ts -t 'Catch pilot' --reporter verbose
```

For the real update, continue in the same shell. The test checks the installer SHA-256 before execution. It installs into a new temporary user directory, uses the native updater on the selected launcher, then removes that directory. The channel version must match the official release being tested. The original run used 0.174.0. The bound native updater was also rechecked against 0.175.0.

```sh
(
  set -eu
  release=$(curl -fsSL https://api.github.com/repos/openai/codex/releases/latest)
  channel=$(printf '%s\n' "$release" | jq -er '.tag_name | capture("^rust-v(?<v>[0-9]+[.][0-9]+[.][0-9]+)$").v')
  test -n "$channel"
  export T3_PILOT_CHANNEL_VERSION="$channel"
  export T3_PILOT_INSTALLER="$trial/install.sh"
  curl -fsSL https://raw.githubusercontent.com/openai/codex/rust-v0.174.0/scripts/install/install.sh -o "$T3_PILOT_INSTALLER"
  pnpm exec vp test run src/provider/Drivers/CodexDriver.test.ts -t 'Catch pilot' --reporter verbose
)
```

## What the host can delegate

- For this layout, `plan` takes over recognizing a moving standalone launcher, finding its installation and choosing the updater. `update` owns invocation, locking and version checks after execution. T3 passes its channel reference so a copy still at 0.173.0 fails even though it meets Catch's minimum. The pilot bypasses T3's standalone ownership and update-command construction for this path. T3 still needs its resolver for other installation methods and providers.
- T3 supplies the instance environment, checks that its own resolved launcher agrees with the plan, evaluates its compatibility manifest, drains running work, refreshes its provider snapshot and reports the result. Keep host tests for these responsibilities. Standalone ownership and installer behavior can be tested once in the maintenance library. The cross-process tests cover the boundary.
- T3 retains the opaque `plan.target_key` with the update action, compares it across fresh resolutions, and passes it to `update --expect-target`. Catch rechecks the selection under its per-user lock and before invoking the updater. A changed selection requires a fresh plan and user action. Helper distribution and support for T3’s other installation methods remain open.

Upstream source portions in the patch are covered by [T3 Code's MIT license](T3-LICENSE).
