import type { Messages } from "../i18n/messages.ts";
import { detectPlatform, macArchitecture, release as configuredRelease } from "../downloads/release.ts";

interface ClientHints {
  platform?: string;
  getHighEntropyValues?: (hints: string[]) => Promise<{ architecture?: string; bitness?: string }>;
}

export function setupDownloads(t: Messages): void {
  const release = configuredRelease;
  if (!release) return;
  const hints = (navigator as Navigator & { userAgentData?: ClientHints }).userAgentData;
  const platform = detectPlatform(
    navigator.userAgent,
    hints?.platform ?? navigator.platform,
    navigator.maxTouchPoints,
  );
  const buttons = document.querySelectorAll<HTMLAnchorElement>("[data-download]");
  const dialog = document.querySelector<HTMLDialogElement>("#download-dialog")!;
  let macUrl: string | null = null;
  const label =
    platform === "mac"
      ? t.macDownload
      : platform === "windows"
        ? release.windows
          ? t.windowsDownload
          : t.windowsUnavailableButton
        : platform === "mobile"
          ? t.downloadOnComputer
          : t.download;
  buttons.forEach((button) => {
    button.querySelector("[data-download-label]")!.textContent = label;
    button.href = platform === "windows" && release.windows ? release.windows : "#downloads";
    if (platform !== "mac") return;
    button.addEventListener("click", (event) => {
      if (macUrl || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0)
        return;
      event.preventDefault();
      dialog.showModal();
    });
  });
  if (platform === "mac" && hints?.getHighEntropyValues) {
    void hints
      .getHighEntropyValues(["architecture", "bitness"])
      .then((values) => {
        const architecture = macArchitecture(values.architecture, values.bitness);
        if (!architecture) return;
        macUrl = release.mac[architecture];
        buttons.forEach((button) => {
          button.href = macUrl!;
        });
      })
      .catch(() => {
        /* Chip selection remains available when hints are denied. */
      });
  }
  document.querySelector(".close-dialog")!.addEventListener("click", () => dialog.close());
  dialog.addEventListener("click", (event) => {
    if (event.target !== dialog) return;
    const box = dialog.getBoundingClientRect();
    if (
      event.clientX < box.left ||
      event.clientX > box.right ||
      event.clientY < box.top ||
      event.clientY > box.bottom
    )
      dialog.close();
  });
}
