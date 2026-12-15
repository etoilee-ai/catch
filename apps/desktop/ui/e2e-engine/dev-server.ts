// The controls of a catch-dev-server (apps/dev-server), for the browser flows and the design's
// screens alike. Plain fetch, so Node scripts use it as Playwright's tests do.

/** What `POST /control/faults` takes (apps/dev-server/src/faults.rs). */
export type Faults = {
  /** Paths under the server's home the system refuses to read. */
  unreadable?: string[];
  /** Records holding one of these texts stop their parser, which isolates their file. */
  isolate?: string[];
  sync?: "blocked" | "disk_full" | "damaged" | "repair";
  watch?: "start" | "path";
  /** A step the writer reports stuck on: reading the first agent's file, with a change waiting. */
  stall?: "read";
  /** The archive parsed again after a new parser version, a third of its files done. */
  reindex?: "running";
  /**
   * Another process holds the store's writer, as `catch sync` does: Catch waits on what it synced.
   * Taken at the next start (`startOver`), which opens Catch again under it; clearing it lets go at once.
   */
  writer?: "held";
};

/** The design's moment: the servers of recorded agent homes start their clock there (`--now`). */
export const designMoment = "2026-11-17T16:38:00+08:00";
export const designNow = new Date(designMoment);

export function devServerClient(port: string | number) {
  async function send(path: string, data: object = {}) {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
    if (!response.ok) throw new Error(`${path}: HTTP ${response.status} ${await response.text()}`);
    return response;
  }
  async function post(path: string, data: object = {}) {
    await send(path, data);
  }
  /** One `Api` method answered by the engine, as the page calls it; an error when it fails. */
  async function call(method: string, args: object = {}) {
    const answer = (await (await send(`/api/${method}`, args)).json()) as { ok?: unknown; error?: unknown };
    if ("error" in answer) throw new Error(`${method}: ${JSON.stringify(answer.error)}`);
    return answer.ok;
  }
  return {
    /**
     * Replaces the faults in the current home, a `writer` one from the next reset; they hold across
     * resets until replaced.
     */
    setFaults: (faults: Faults) => post("/control/faults", faults),
    /**
     * Starts the store over meeting `faults` from its first sync; `start` for a user not in yet
     * (`first-run`) or one who has not let Catch into a protected folder (`folders-unasked`).
     */
    startOver: async ({
      faults = {},
      start,
    }: {
      faults?: Faults;
      start?: "first-run" | "folders-unasked" | "cli-maintenance" | "markdown-library";
    } = {}) => {
      await post("/control/faults", faults);
      await post(start ? `/reset?${start}` : "/reset");
    },
    /** Holds, delays or fails one `Api` method until the next reset (apps/dev-server/src/controls.rs). */
    control: (data: object) => post("/control", data),
    /** Tells the scripted agent how the next connection answers (apps/dev-server/src/agent.rs). */
    controlAgent: (data: object) => post("/control/agent", data),
    /** Hands the turn of a prompt that says to step its next ACP session updates, ending it with `end`. */
    stepAgent: (step: { updates?: object[]; end?: "end_turn" | "cancelled" }) =>
      post("/control/agent/step", step),
    call,
    /** The server's agent home, where the fixture's conversations and their folders are. */
    homeDir: async () => (await call("homeDir")) as string,
  };
}

export type DevServerClient = ReturnType<typeof devServerClient>;
