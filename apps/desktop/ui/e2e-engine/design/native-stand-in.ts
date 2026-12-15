import type { Page } from "@playwright/test";
import type { Api, QuitStatus } from "../../src/api/api";

/** How the shell's quit stand-in answers besides asking about `conversations` running. */
export interface QuitOutcome {
  /** Closing cannot confirm that the background stopped. */
  failure?: boolean;
  /** Cancelling never finishes. */
  pending?: boolean;
  /** Quitting anyway never finishes. */
  quitAnywayPending?: boolean;
}

/** Fixed shell outcomes: these tests do not exercise native shutdown or updater IO. */
export async function quitStandIn(page: Page, conversations: number, outcome: QuitOutcome = {}) {
  await page.addInitScript(
    (settings) => {
      const never = () => new Promise<never>(() => {});
      let status: QuitStatus = { kind: "asking", conversations: settings.conversations };
      (globalThis as unknown as { catchNativeStandIn: Partial<Api> }).catchNativeStandIn = {
        quitStatus: async () => status,
        confirmQuit: async () => {
          if (settings.failure) {
            status = { kind: "failed", reason: "unconfirmed" };
            throw { kind: "shutdown", reason: "unconfirmed" };
          }
          status = { kind: "stopping" };
        },
        cancelQuit: async () => {
          if (settings.pending) await never();
          status = { kind: "open" };
        },
        ...(settings.quitAnywayPending ? { quitAnyway: never } : {}),
      };
    },
    { conversations, ...outcome },
  );
}

export async function updateStandIn(
  page: Page,
  failure = false,
  linkFailure = false,
  notes?: string,
  pending?: "downloading" | "installing",
  conversations = 0,
) {
  await page.addInitScript(
    ({
      shouldFail,
      linkFailure: cannotOpenLink,
      notes: releaseNotes,
      pending: pendingStage,
      conversations: activeConversations,
    }) => {
      (globalThis as unknown as { catchNativeStandIn: Partial<Api> }).catchNativeStandIn = {
        appVersion: async () => "0.1.0",
        prepareAppUpdate: async (allowInterrupt) => {
          if (!allowInterrupt && activeConversations > 0) return activeConversations;
          if (shouldFail) throw { kind: "shutdown", reason: "unconfirmed" };
          sessionStorage.setItem("update-prepared", "true");
          return null;
        },
        openExternalUrl: async (url) => {
          if (cannotOpenLink) throw new Error("No browser is configured");
          sessionStorage.setItem("opened-update-link", url);
        },
        updates: {
          check: async () => ({
            version: "0.1.1",
            notes:
              releaseNotes ??
              "## 0.1.1\n\n- **资料搜索**：全局搜索支持按资料标题查找来源对话。\n\n[查看完整变更](https://github.com/example/catch/compare/v0.1.7-internal...v0.1.8-internal)",
            download: async (progress) => {
              progress(0.5);
              if (pendingStage === "downloading") await new Promise<void>(() => {});
            },
            install: async () => {
              sessionStorage.setItem("update-installed", "true");
              if (pendingStage === "installing") await new Promise<void>(() => {});
            },
            close: async () => {},
          }),
          restart: async () => {
            sessionStorage.setItem("update-restarted", "true");
          },
        },
      };
    },
    { shouldFail: failure, linkFailure, notes, pending, conversations },
  );
}

/** Diagnostics that are still being gathered, cannot be written, or were written as `text`. */
export async function diagnosticsStandIn(page: Page, outcome: "pending" | "failed" | { text: string }) {
  await page.addInitScript((answer) => {
    (globalThis as unknown as { catchNativeStandIn: Partial<Api> }).catchNativeStandIn = {
      diagnostics: () =>
        answer === "failed"
          ? Promise.reject({ kind: "failed", message: "disk full" })
          : answer === "pending"
            ? new Promise<string>(() => {})
            : Promise.resolve(answer.text),
    };
  }, outcome);
}

/** The native folder picker, answering `directory`. */
export async function pickDirectoryStandIn(page: Page, directory: string) {
  await page.addInitScript((picked) => {
    (globalThis as unknown as { catchNativeStandIn: Partial<Api> }).catchNativeStandIn = {
      pickDirectory: async () => picked,
    };
  }, directory);
}

/** Native shell answers to `methods` that never come, so the action calling one stays pending. */
export async function neverAnswers(page: Page, methods: (keyof Api)[]) {
  await page.addInitScript((names) => {
    const never = () => new Promise<never>(() => {});
    (globalThis as unknown as { catchNativeStandIn: object }).catchNativeStandIn = Object.fromEntries(
      names.map((name) => [name, never]),
    );
  }, methods);
}
