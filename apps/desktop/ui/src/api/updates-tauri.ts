import { commands } from "@catch/bindings";
import { relaunch } from "@tauri-apps/plugin-process";
import { Update } from "@tauri-apps/plugin-updater";

import { isMac, isWindows } from "../lib/platform";
import type { UpdateChannel } from "./updates";
import { pluginFailure } from "./plugin-errors";

// Catch publishes packages and an update feed for macOS and Windows. Preview and development
// packages have no feed or signing key. On Windows, installing hands over to the installer, which
// ends Catch and starts it again, so `install` does not return there.
export const updateChannel: UpdateChannel | null =
  (isMac || isWindows) && import.meta.env.VITE_CATCH_UPDATES === "1"
    ? {
        async check() {
          const metadata = await commands.checkAppUpdate();
          if (metadata === null) return null;
          const update = new Update({ ...metadata, body: metadata.body ?? undefined });
          return {
            version: update.version,
            notes: update.body?.trim() ?? "",
            download(onProgress) {
              let total: number | undefined;
              let received = 0;
              return update
                .download((event) => {
                  if (event.event === "Started") total = event.data.contentLength;
                  if (event.event === "Progress") received += event.data.chunkLength;
                  if (total && total > 0) onProgress(Math.min(received / total, 1));
                })
                .catch(pluginFailure);
            },
            install: () => update.install().catch(pluginFailure),
            close: () => update.close(),
          };
        },
        restart: relaunch,
      }
    : null;
