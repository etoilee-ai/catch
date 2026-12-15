import type { CommandError } from "./api";

/**
 * Tauri plugins (clipboard, updater, opener, dialog) reject with their own text as a bare string, which the UI
 * would take for its own words. As a `failed` code it is the system's text: kept for 「详情」.
 */
export function pluginFailure(error: unknown): Promise<never> {
  const failed: CommandError = { kind: "failed", message: String(error), retryable: true };
  return Promise.reject(failed);
}
