import { commands } from "@catch/bindings";

import type { TelemetryApi } from "./telemetry-api";

export const telemetryApi: TelemetryApi = {
  telemetrySettings: () => commands.telemetrySettings(),
  setTelemetry: (stream, on) => commands.setTelemetry(stream, on),
  track: (event) =>
    commands.track(event).then(
      () => {},
      () => {},
    ),
  reportUiLanguage: (language) => commands.reportUiLanguage(language).catch(() => {}),
};
