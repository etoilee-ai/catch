import type {
  CopiedContext,
  Language,
  TelemetrySettings_Serialize,
  TelemetryStream,
  UiUsage,
} from "@catch/bindings";

export type TelemetrySettings = TelemetrySettings_Serialize;
export type { CopiedContext, TelemetryStream, UiUsage };

/** The anonymous diagnostics and usage statistics of ADR-0009: their settings and what the UI reports. */
export interface TelemetryApi {
  /** The two reporting switches and the diagnostic ID; `null` in a build that never reports. */
  telemetrySettings(): Promise<TelemetrySettings | null>;
  /** Turns a stream on or off; off deletes its unsent records. Resolves to the settings now. */
  setTelemetry(stream: TelemetryStream, on: boolean): Promise<TelemetrySettings | null>;
  /**
   * Usage the UI saw (docs/TELEMETRY.md). Never rejects: a report that cannot be made is dropped,
   * as nothing the user does depends on it.
   */
  track(event: UiUsage): Promise<void>;
  /** The language the UI shows, sent with later reports. Never rejects. */
  reportUiLanguage(language: Language): Promise<void>;
}
