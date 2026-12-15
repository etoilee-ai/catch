// The CLI in the app's `bin/`: its file is named as `BuildChannel::command` names it in Rust, since
// channels keep separate data and so each has its own command (ADR-0015 §2), and it reports the
// app's version.
export type Channel = "dev" | "nightly" | "stable";

export function cliCommand(channel: Channel) {
  return channel === "stable" ? "catch" : `catch-${channel}`;
}

/** Stable carries the CLI once its output is a contract agents can rely on (ADR-0015 §5). */
export function shipsCli(channel: Channel) {
  return channel !== "stable";
}

/**
 * The version the app is built with: a release's, else one passed with `tauri build --config`, which
 * Tauri hands its build hook as TAURI_CONFIG, else `configured`, the one in tauri.conf.json.
 */
export function cliVersion(env: NodeJS.ProcessEnv, configured: string) {
  const passed = env.TAURI_CONFIG
    ? (JSON.parse(env.TAURI_CONFIG) as { version?: string }).version
    : undefined;
  return env.CATCH_RELEASE_VERSION || passed || configured;
}
