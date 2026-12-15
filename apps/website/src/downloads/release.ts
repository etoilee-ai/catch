export type Platform = "mac" | "windows" | "mobile" | "unknown";
export type MacArchitecture = "arm64" | "x64";
export interface DownloadRelease {
  version: string;
  mac: Record<MacArchitecture, string>;
  windows: string | null;
}

export const repository = "https://github.com/etoilee-ai/catch";

// Enable direct downloads only after the selected release assets are publicly available.
export function releaseFor(version?: string, windows = true): DownloadRelease | null {
  if (!version) return null;
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u.test(version))
    throw new Error("PUBLIC_CATCH_VERSION must be a stable version like 1.2.3");
  const tag = `v${version}`;
  const installer = `${repository}/releases/download/${tag}/Catch-${tag}-`;
  return {
    version,
    mac: {
      arm64: `${installer}macOS-aarch64.dmg`,
      x64: `${installer}macOS-x86_64.dmg`,
    },
    windows: windows ? `${installer}Windows-x86_64-setup.exe` : null,
  };
}

export const release = releaseFor(
  import.meta.env?.PUBLIC_CATCH_VERSION,
  import.meta.env?.PUBLIC_CATCH_WINDOWS !== "false",
);

export function detectPlatform(userAgent: string, platform: string, touchPoints: number): Platform {
  if (
    /Android|iPhone|iPad|iPod|Mobile|Windows Phone/i.test(userAgent) ||
    (/Mac/i.test(platform) && touchPoints > 1)
  )
    return "mobile";
  if (/Windows/i.test(userAgent) || /Win/i.test(platform)) return "windows";
  if (/Macintosh|Mac OS X/i.test(userAgent) || /Mac/i.test(platform)) return "mac";
  return "unknown";
}

// Reduced user agents may say Intel on Apple Silicon; only explicit client hints select a chip.
export function macArchitecture(architecture?: string, bitness?: string): MacArchitecture | null {
  if (bitness !== "64") return null;
  if (architecture === "arm") return "arm64";
  if (architecture === "x86") return "x64";
  return null;
}
