// The packages one release publishes. Each target is built and tested on its own runner, sealed as
// its own stable candidate, and published to the platform feed Tauri's updater reads.

export const macosTargets = ["macos-aarch64", "macos-x86_64"] as const;
export const targets = [...macosTargets, "windows-x86_64"] as const;
export type Target = (typeof targets)[number];

export interface Package {
  /** The feed's `platforms` key (`{os}-{arch}` as the updater names it). */
  platform: string;
  /** What a person downloads to install. */
  installer: string;
  /** What the updater downloads; a Windows update runs the installer itself. */
  update: string;
  /** The end of the GitHub release asset name, after `Catch-<tag>-`. */
  asset: string;
  /** `process.platform` and `process.arch` of the runner that tested it. */
  system: "darwin" | "win32";
  architecture: "arm64" | "x64";
}

export const packages: Record<Target, Package> = {
  "macos-aarch64": {
    platform: "darwin-aarch64",
    installer: "Catch.dmg",
    update: "Catch.app.tar.gz",
    asset: "macOS-aarch64.dmg",
    system: "darwin",
    architecture: "arm64",
  },
  "macos-x86_64": {
    platform: "darwin-x86_64",
    installer: "Catch.dmg",
    update: "Catch.app.tar.gz",
    asset: "macOS-x86_64.dmg",
    system: "darwin",
    architecture: "x64",
  },
  "windows-x86_64": {
    platform: "windows-x86_64",
    installer: "Catch-setup.exe",
    update: "Catch-setup.exe",
    asset: "Windows-x86_64-setup.exe",
    system: "win32",
    architecture: "x64",
  },
};

/** The built files of a target: installer, update and the update's signature. */
export function packageFiles(target: Target): string[] {
  const { installer, update } = packages[target];
  return [...new Set([installer, update, `${update}.sig`])];
}

// These skip only a platform feed's HTTP 404, never a malformed feed or failed upgrade.
export const firstStable = "bootstrap: stable platform feed returned HTTP 404";
export const firstWindows = "bootstrap: Windows stable feed returned HTTP 404";
