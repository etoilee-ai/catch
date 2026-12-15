// What a shot readies before its page opens: what the server holds, fails or has lost once it
// started over (`prepare`), and the page's native stand-ins (`setup`).
import type { Page } from "@playwright/test";

import type { DevServerClient } from "../e2e-engine/dev-server.ts";
import { pickDirectoryStandIn } from "../e2e-engine/design/native-stand-in.ts";

/**
 * A store with nothing in it: the user excluded the home every conversation ran in, so the engine
 * deleted them all and keeps none it reads later (`excludeDir`). The agents are still found.
 */
export async function emptyStore(design: DevServerClient) {
  await design.call("excludeDir", { dir: await design.homeDir() });
}

/** Reads of `methods` that never finish, so what waits on them stays pending. */
export const hold =
  (...methods: string[]) =>
  async (design: DevServerClient) => {
    for (const method of methods) await design.control({ method, hold: true });
  };

/** A read the store was too busy to answer, which the page may retry (`CommandError`). */
export const storeBusy = { kind: "store", reason: { code: "busy" }, retryable: true };

/** `method` fails as a busy store does. */
export const failBusy = (method: string) => (design: DevServerClient) =>
  design.control({ method, error: storeBusy });

/** The native folder picker answers the sample's `catch` project, in the server's home. */
export const pickCatch = async (page: Page, design: DevServerClient) =>
  pickDirectoryStandIn(page, `${await design.homeDir()}/catch`);
