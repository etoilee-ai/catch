/**
 * Whether the app runs on Windows, where files are shown in File Explorer rather than Finder. The
 * system WebView says so in its user agent.
 */
export const isWindows = typeof navigator !== "undefined" && /Windows/i.test(navigator.userAgent);

/**
 * Whether the app runs on macOS, where the window's traffic lights sit inside the rail (the window
 * has no title bar there) and shortcuts use ⌘.
 */
export const isMac = typeof navigator !== "undefined" && /Macintosh|Mac OS X/i.test(navigator.userAgent);
