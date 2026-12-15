import type { Page } from "@playwright/test";
import type { CliInstallView, CliInstallResult } from "../../src/api";
import { streamingAgent } from "./sample.ts";

/** Installation, authentication and their native events are stood in. Archive reads and the
 * recovered chat run through the real engine and scripted ACP agent, without a model request. */
export async function cliInstallStandIn(
  page: Page,
  scenario:
    | "missing"
    | "pending"
    | "failed"
    | "ready"
    | "reconnect"
    | "unbound-update"
    | "unconfirmed"
    | "login-unconfirmed" = "missing",
) {
  let installed = scenario === "ready" || scenario === "reconnect" || scenario === "login-unconfirmed";
  let authenticated = installed;
  let installs = 0;
  let logins = 0;
  let cancelled = false;
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const plan: CliInstallView = {
    blocked: scenario === "login-unconfirmed" ? "active_chats" : null,
    action: scenario === "unbound-update" ? "update" : installed ? "ready" : "install",
    publisher: "OpenAI",
    source: "https://raw.githubusercontent.com/openai/codex/rust-v0.174.0/scripts/install/install.sh",
    location: "/Users/example/.local/bin/codex",
    phase: null,
    operation: null,
    plan_id: null,
    detail: null,
  };
  await page.addInitScript(() => {
    const Native = EventSource;
    const streams: EventSource[] = [];
    class NativeEvents extends Native {
      constructor(url: string | URL, options?: EventSourceInit) {
        super(url, options);
        streams.push(this);
      }
    }
    Object.assign(globalThis, {
      EventSource: NativeEvents,
      emitInstallProgress: () => {
        streams.forEach((stream) => stream.dispatchEvent(new Event("chat")));
      },
    });
  });
  const emit = () =>
    page.evaluate(() => {
      (globalThis as unknown as { emitInstallProgress(): void }).emitInstallProgress();
    });
  await page.route("**/__engine/api/chatCliInstallPlan", (route) =>
    (route.request().postDataJSON() as { agent: string }).agent === streamingAgent
      ? route.fulfill({ json: { ok: plan } })
      : route.continue(),
  );
  if (scenario === "reconnect")
    await page.route("**/__engine/api/chatOpen", (route) =>
      authenticated
        ? route.continue()
        : route.fulfill({
            json: {
              error: {
                kind: "chat_setup",
                reason: {
                  code: "missing_cli",
                  program: "codex",
                  override_variable: "AGENT_CLI_CODEX_PATH",
                },
              },
            },
          }),
    );
  await page.route("**/__engine/api/chatCapabilities", (route) =>
    authenticated
      ? route.continue()
      : route.fulfill({
          json: {
            ok: [
              {
                agent: streamingAgent,
                available: false,
                reason: null,
                setup_issue: "missing_cli",
                shutdown: null,
                setup_failure: {
                  code: "missing_cli",
                  program: "codex",
                  override_variable: "AGENT_CLI_CODEX_PATH",
                },
              },
            ],
          },
        }),
  );
  await page.route("**/__engine/api/chatInstallCli", async (route) => {
    const { signIn: login } = route.request().postDataJSON() as { signIn: boolean };
    if (scenario === "unconfirmed" || scenario === "login-unconfirmed") {
      if (login) logins++;
      else installs++;
      plan.blocked = null;
      plan.phase = login ? "signing_in" : "verifying";
      plan.operation = "native-unconfirmed-1";
      await emit();
      await route.fulfill({ json: { error: { kind: "shutdown", reason: "unconfirmed" } } });
      return;
    }
    if (login) {
      logins++;
      authenticated = true;
    } else if (!installed) {
      installs++;
      plan.phase = "downloading";
      plan.operation = "native-install-1";
      await emit();
      if (scenario === "pending") await pending;
      installed = !cancelled && scenario !== "failed";
      plan.action = installed ? "ready" : "install";
    }
    plan.phase = null;
    plan.operation = null;
    const result: CliInstallResult = {
      failure: cancelled ? "cancelled" : scenario === "failed" ? "integrity" : null,
      authentication: installed ? (authenticated ? "authenticated" : "required") : null,
      detail: scenario === "failed" ? "installer SHA-256 mismatch" : null,
    };
    await route.fulfill({ json: { ok: result } });
  });
  await page.route("**/__engine/api/chatCancelCliInstall", async (route) => {
    cancelled = true;
    release();
    await route.fulfill({ json: { ok: true } });
  });
  return {
    finish: release,
    installs: () => installs,
    logins: () => logins,
    removedExternally: () => {
      installed = false;
      authenticated = false;
      plan.action = "install";
    },
  };
}
