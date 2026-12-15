import type { Page } from "@playwright/test";

/** A native-only preference and OS authorization stand-in; engine reads still use the fixture. */
export async function backgroundArchiveStandIn(
  page: Page,
  mode:
    | "read-failed"
    | "requires_approval"
    | "not_loaded"
    | "move_to_applications"
    | "registration_outdated"
    | "failed"
    | "ready",
) {
  await page.addInitScript((initial) => {
    const browser = globalThis as unknown as {
      catchNativeStandIn: object;
      sessionStorage: Storage;
    };
    browser.sessionStorage.setItem("collector-mode", initial);
    browser.sessionStorage.setItem("collector-saves", "0");
    browser.sessionStorage.setItem("collector-reads", "0");
    let enabled = true;
    browser.catchNativeStandIn = {
      openLoginItems: async () => {
        if (browser.sessionStorage.getItem("login-items") === "failed")
          throw new Error("Permission denied (os error 13)");
        browser.sessionStorage.setItem("login-items", "opened");
      },
      backgroundArchiveSettings: async () => {
        const storage = browser.sessionStorage;
        storage.setItem("collector-reads", String(Number(storage.getItem("collector-reads")) + 1));
        if (storage.getItem("collector-mode") === "read-failed")
          throw new Error("Permission denied (os error 13)");
        const kind = storage.getItem("collector-mode");
        const problem =
          kind === "ready"
            ? null
            : kind === "failed"
              ? { kind, detail: "Permission denied (os error 13)" }
              : { kind };
        return {
          available: true,
          enabled,
          registered: enabled && !problem,
          problem,
        };
      },
      setBackgroundArchive: async (choice: boolean) => {
        const storage = browser.sessionStorage;
        storage.setItem("collector-saves", String(Number(storage.getItem("collector-saves")) + 1));
        enabled = choice;
        storage.setItem("collector-mode", "ready");
        return { available: true, enabled, registered: enabled, problem: null };
      },
    };
  }, mode);
}
