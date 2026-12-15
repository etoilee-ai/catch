import { matchQuery, type QueryClient, type QueryKey } from "@tanstack/react-query";

import type { Changes } from "../api";
import { libraryKeys } from "./library";
import { appKeys } from "./app";
import { artifactKeys } from "./artifacts";
import { chatKeys } from "./chat";
import { projectKeys } from "./projects";
import { searchKeys } from "./search";
import { sessionKeys } from "./sessions";
import { sourceKeys } from "./sources";
import { backgroundArchiveKeys } from "./background-archive";
import { telemetryKeys } from "./telemetry";

type Change = keyof Changes;

/** What the archive and the index hold, which a sync and the user's changes alike can alter. */
const STORED: Change[] = ["data", "edits"];
const RECEIPT_WAIT_MS = 10_000;
const editReloads = new WeakMap<QueryClient, Map<string, (reload: Promise<void>) => void>>();

/** Each stored query's prefix with the changes that can make it stale (ADR-0002 §2). */
export const STALE_AFTER: ReadonlyArray<readonly [QueryKey, readonly Change[]]> = [
  [libraryKeys.all, ["sync", "data", "edits"]],
  [appKeys.localData, ["sync", "data", "edits"]],
  [appKeys.markdownGeneration, ["sync", "edits"]],
  [appKeys.markdownLibrary, ["edits"]],
  [appKeys.firstRun, ["edits"]],
  [appKeys.syncState, ["sync"]],
  [appKeys.syncStall, ["sync"]],
  [appKeys.watchProblem, ["watch"]],
  [projectKeys.list, STORED],
  [projectKeys.hidden, STORED],
  [projectKeys.overviews, STORED],
  [projectKeys.changes, ["edits"]],
  [projectKeys.placedAll, STORED],
  [projectKeys.activityAll, STORED],
  [projectKeys.purposesAll, STORED],
  // Letting Catch into a folder is an edit; System Settings changes the answer without one, which
  // `useFolderAnswers` reads again.
  [projectKeys.folderAccess, STORED],
  [sessionKeys.all, STORED],
  [sessionKeys.activityAll, STORED],
  [sessionKeys.latest, STORED],
  [searchKeys.all, [...STORED, "bodies"]],
  [searchKeys.conversationsAll, STORED],
  [searchKeys.prompts, STORED],
  [artifactKeys.all, STORED],
  [artifactKeys.histories, STORED],
  // A preview reads the file itself; an agent that rewrites it writes records a sync archives.
  [artifactKeys.previews, ["data"]],
  [chatKeys.histories, ["data", "chats"]],
  [chatKeys.referencePreviews, ["data", "edits", "chats"]],
  [chatKeys.relays, STORED],
  [chatKeys.handoffContexts, STORED],
  [chatKeys.attention, ["data", "edits", "chats"]],
  // Each finished sync says when it last read each agent.
  [sourceKeys.health, ["sync", "data", "edits"]],
  // Whether each location exists can change as the agent's files do.
  [sourceKeys.locations, STORED],
  [sourceKeys.directories, ["edits"]],
  [sourceKeys.excludedDirs, ["edits"]],
  // A generation checkpoint can publish AGENTS.md without importing a new session.
  // Agent configuration and the library location also change after edits.
  [sourceKeys.skills, ["sync", "data", "edits"]],
];

/** The other query prefixes and what controls their freshness. */
export const OTHER_REFRESH_TRIGGERS: ReadonlyArray<readonly [QueryKey, string]> = [
  [appKeys.version, "Fixed for this build."],
  [appKeys.homeDir, "Fixed for this process."],
  [appKeys.agents, "The adapters included in this build are fixed."],
  [chatKeys.all, "Live connections refresh on ChatChanged."],
  [chatKeys.followups, "The window updates its own queue directly in the cache."],
  [chatKeys.images, "Entry identity and content size key the lookup; missing content has its own retry."],
  [chatKeys.allTurnChanges, "Keyed by the completed turn's tools."],
  [chatKeys.cliUpdates, "Rechecks on window focus and after explicit CLI maintenance."],
  [chatKeys.cliInstalls, "ChatChanged announces installation progress; focus and explicit actions recheck."],
  [chatKeys.capabilities, "Rechecks installed tools on mount; source settings set the launch environment."],
  [backgroundArchiveKeys.settings, "The native settings command updates this cache entry."],
  [telemetryKeys.settings, "The settings mutation updates this cache entry."],
  [
    sourceKeys.terminalCommand,
    "Nothing stored decides it: read on each visit to the command line settings and after adding or removing it there.",
  ],
];

/**
 * Reads again what `changes` can have made stale. A read that failed is tried again on any change:
 * what it waited for, such as the first sync or the writer, comes with one.
 */
export async function refreshAfter(
  client: QueryClient,
  changes: Changes,
  receipts: readonly string[] = [],
): Promise<void> {
  const stale = STALE_AFTER.filter(([, after]) => after.some((change) => changes[change]));
  const reloading = client.invalidateQueries({
    predicate: (query) =>
      query.state.status === "error" || stale.some(([queryKey]) => matchQuery({ queryKey }, query)),
  });
  const waiting = editReloads.get(client);
  for (const receipt of receipts) waiting?.get(receipt)?.(reloading);
  await reloading;
}

/** Listen before sending the command: the edit's event and reply can arrive in either order. */
export async function writeAndWaitForReads<T>(
  client: QueryClient,
  write: (receipt: string) => Promise<T>,
): Promise<T> {
  const receipt = crypto.getRandomValues(new Uint32Array(4)).join("-");
  const waiting = editReloads.get(client) ?? new Map<string, (reload: Promise<void>) => void>();
  editReloads.set(client, waiting);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const reloaded = new Promise<void>((resolve) => {
    waiting.set(receipt, (reload) => {
      waiting.delete(receipt);
      clearTimeout(timer);
      resolve(reload);
    });
  });
  try {
    const result = await write(receipt);
    // A confirmed write may have lost its announcement. Only bound the wait for
    // the receipt: neither a slow write nor a slow reload should trigger another read.
    if (waiting.has(receipt)) {
      timer = setTimeout(() => {
        void refreshAfter(
          client,
          { edits: true, data: false, sync: false, watch: false, chats: false, bodies: false },
          [receipt],
        );
      }, RECEIPT_WAIT_MS);
    }
    await reloaded;
    return result;
  } finally {
    waiting.delete(receipt);
  }
}

/**
 * What reads files in the folders macOS protects (ADR-0011), read again once macOS answers there
 * differently: titles, READMEs, purposes and previews come or go with no change Catch stores.
 */
const READ_IN_PROTECTED_FOLDERS: QueryKey[] = [
  projectKeys.list,
  projectKeys.overviews,
  projectKeys.purposesAll,
  searchKeys.all,
  artifactKeys.all,
  artifactKeys.previews,
];

export async function refreshReadsInProtectedFolders(client: QueryClient): Promise<void> {
  await Promise.all(READ_IN_PROTECTED_FOLDERS.map((queryKey) => client.invalidateQueries({ queryKey })));
}
