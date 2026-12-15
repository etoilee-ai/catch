import { spawnSync } from "node:child_process";

// The commit hook often builds xtask first in a fresh checkout.
export function cargoEnv() {
  const env: NodeJS.ProcessEnv = { ...process.env, CARGO_PROFILE_DEV_DEBUG: "0", CARGO_INCREMENTAL: "0" };
  if (
    env.RUSTC_WRAPPER === undefined &&
    env.CARGO_BUILD_RUSTC_WRAPPER === undefined &&
    spawnSync("sccache", ["--version"], { stdio: "ignore" }).status === 0
  ) {
    env.RUSTC_WRAPPER = "sccache";
  }
  return env;
}
