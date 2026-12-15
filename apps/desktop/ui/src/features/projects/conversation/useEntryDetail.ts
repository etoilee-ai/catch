import type { ChatDetail } from "../../../api";
import { useEffect, useRef, useState } from "react";
import { errorMessage, useApi, type ChatEntry, knownErrorMessage, errorDetail } from "../../../api";
import { useLocale, useMessages } from "../../../lib/i18n";
import type { FileScope } from "./FileActions";
import { messages } from "./messages";

type Intent = { scope: string; revision: string; sequence: number; automatic: boolean };

type Display = {
  scope: string;
  revision: string;
  detail: ChatDetail;
};

/** A retained display keeps its interpretation while newer metadata waits for an explicit read. */
export function useEntryDetail(
  entry: ChatEntry,
  files: FileScope,
  loadDetail: (id: string, expectedRevision?: string) => Promise<ChatDetail>,
  ongoing: boolean,
) {
  const api = useApi();
  const locale = useLocale();
  const t = useMessages(messages);
  const scope = JSON.stringify([files.agent, files.sessionId, files.branchId, files.runtimeId, entry.id]);
  const revision = JSON.stringify([
    scope,
    entry.detail_revision,
    entry.detail_format,
    entry.detail_bytes,
    entry.unavailable_bytes,
    entry.text,
  ]);
  const [loaded, setLoaded] = useState<Display | null>(null);
  const [expanded, setExpanded] = useState(false);
  const feedback = useDetailIntent(scope, revision);
  const [copiedRevision, setCopiedRevision] = useState<string | null>(null);
  const request = useRef<{ revision: string; promise: Promise<ChatDetail> } | null>(null);
  const current = useRef({ scope, revision, entry, loadDetail, expanded });
  current.current = { scope, revision, entry, loadDetail, expanded };
  const display = loaded?.scope === scope ? loaded : null;
  const outdated = display !== null && display.revision !== revision;
  const canLoadOutput =
    entry.kind === "tool" &&
    display?.revision !== revision &&
    entry.detail_bytes > 0 &&
    entry.unavailable_bytes === 0;
  const read = (selected: typeof current.current) => {
    if (request.current?.revision === selected.revision) return request.current.promise;
    const promise = selected.entry.detail_bytes
      ? selected.loadDetail(selected.entry.id, selected.entry.detail_revision)
      : Promise.resolve(inlineDetail(selected.entry));
    request.current = { revision: selected.revision, promise };
    return promise;
  };
  const remember = (selected: typeof current.current, detail: ChatDetail, intent: Intent) => {
    if (feedback.owns(intent) && current.current.revision === selected.revision)
      setLoaded({
        scope: selected.scope,
        revision: selected.revision,
        detail,
      });
  };
  const report = (selected: typeof current.current, e: unknown, intent: Intent) => {
    if (request.current?.revision === selected.revision) request.current = null;
    feedback.fail(intent, e);
  };
  const load = async (automatic = false) => {
    const selected = current.current;
    const intent = feedback.begin(selected.revision, true, automatic);
    setExpanded(true);
    try {
      const text = await read(selected);
      if (current.current.revision === selected.revision) remember(selected, text, intent);
      else if (!automatic) feedback.fail(intent, t.outputReadChanged);
    } catch (e) {
      if (!automatic || current.current.revision === selected.revision)
        report(selected, current.current.revision === selected.revision ? e : t.outputReadChanged, intent);
    } finally {
      feedback.finish(intent);
    }
  };
  useAutomaticRefresh(
    revision,
    expanded && canLoadOutput && !ongoing && !feedback.reading && feedback.readFailure === null,
    entry.detail_bytes,
    () => load(true),
  );
  useEffect(() => {
    if (expanded && canLoadOutput) void load();
    // An already expanded reader follows a new route once, independent of streaming cadence.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope]);
  const copy = async (diagnostics = false) => {
    setCopiedRevision(null);
    let selected = current.current;
    const intent = feedback.begin(selected.revision, selected.entry.detail_bytes > 0);
    let writing = false;
    try {
      let output = selected.entry.detail_bytes ? await read(selected) : inlineDetail(selected.entry);
      // Follow one delivered revision at most. A continuously changing body must not trap copy
      // in an unbounded full-body chase, or cross into a retired conversation's reader route.
      if (selected.revision !== current.current.revision) {
        if (selected.scope !== current.current.scope) return;
        selected = current.current;
        if (selected.entry.unavailable_bytes > 0) return;
        output = await read(selected);
      }
      if (selected.revision !== current.current.revision) throw { kind: "chat_detail_changed" };
      if (selected.entry.unavailable_bytes > 0) return;
      if (current.current.expanded) remember(selected, output, intent);
      writing = true;
      await api.chatCopy(selected.entry.kind === "tool" && !diagnostics ? output.copy : output.raw);
      if (feedback.owns(intent)) setCopiedRevision(selected.revision + (diagnostics ? ":diagnostics" : ""));
    } catch (e) {
      if (writing) feedback.failClipboard(intent, e);
      else report(selected, e, intent);
    } finally {
      feedback.finish(intent);
    }
  };
  const { readFailure, clipboardFailure } = feedback;
  const error = [
    readFailure && errorMessage(readFailure.error, locale),
    // A copy that failed for no reason Catch can name says so without a stand-in reason.
    clipboardFailure && t.copyFailed(knownErrorMessage(clipboardFailure.error, locale)),
  ]
    .filter(Boolean)
    .join("\n");
  const technical = [readFailure, clipboardFailure]
    .map((failure) => failure && errorDetail(failure.error))
    .filter(Boolean)
    .join("\n");
  return {
    detail: display?.detail ?? null,
    outdated,
    canLoadOutput,
    busy: feedback.busy,
    reading: feedback.reading,
    error: error || null,
    /** The failing system's own words behind `error`, for 「详情」. */
    technical: technical || null,
    copied: copiedRevision === revision,
    diagnosticsCopied: copiedRevision === revision + ":diagnostics",
    load,
    copy,
  };
}

/** Metadata is cheap; ended-turn full bodies get a trailing read within an 8 MiB/s IO budget.
 * The delay coalesces late packets without treating silence as a provider completion signal.
 * Running turns do no automatic full-body IO; explicit actions remain available at any time.
 */
function useAutomaticRefresh(revision: string, enabled: boolean, bytes: number, load: () => Promise<void>) {
  const last = useRef(0);
  const latest = useRef<{ revision: string; load: () => Promise<void> } | null>(null);
  useEffect(() => {
    latest.current = { revision, load };
  }, [revision, load]);
  useEffect(() => {
    if (!enabled) return;
    const delay = Math.ceil(Math.max(250, last.current + (bytes / (8 * 1024 * 1024)) * 1000 - Date.now()));
    const timer = window.setTimeout(() => {
      last.current = Date.now();
      if (latest.current?.revision === revision) void latest.current.load();
    }, delay);
    return () => window.clearTimeout(timer);
  }, [revision, enabled, bytes]);
}

/** Feedback belongs to the latest detail action in a route, even as metadata keeps advancing. */
function useDetailIntent(scope: string, revision: string) {
  const sequence = useRef(0);
  const route = useRef(scope);
  const [pending, setPending] = useState<Intent | null>(null);
  // The rejection itself (or the UI's own words, as a string), so 「详情」 can show the system's text.
  const [failure, setFailure] = useState<(Intent & { error: unknown }) | null>(null);
  const [clipboardFailure, setClipboardFailure] = useState<{ scope: string; error: unknown } | null>(null);
  useEffect(() => {
    if (route.current !== scope) {
      route.current = scope;
      sequence.current++;
      setPending(null);
      setFailure(null);
      setClipboardFailure(null);
    }
  }, [scope]);
  const owns = (intent: Intent) => intent.scope === route.current && intent.sequence === sequence.current;
  const begin = (selected: string, reading: boolean, automatic = false): Intent => {
    const intent = { scope: route.current, revision: selected, sequence: ++sequence.current, automatic };
    setPending(reading ? intent : null);
    setFailure(null);
    if (!automatic) setClipboardFailure(null);
    return intent;
  };
  const finish = (intent: Intent) => {
    if (owns(intent)) setPending(null);
  };
  const fail = (intent: Intent, error: unknown) => {
    if (owns(intent)) {
      setPending(null);
      setFailure({ ...intent, error });
    }
  };
  const failClipboard = (intent: Intent, error: unknown) => {
    if (owns(intent)) setClipboardFailure({ scope: intent.scope, error });
  };
  return {
    begin,
    owns,
    finish,
    fail,
    failClipboard,
    clipboardFailure: clipboardFailure?.scope === scope ? clipboardFailure : null,
    busy: pending?.scope === scope && pending.revision === revision,
    reading: pending?.scope === scope,
    readFailure:
      failure?.scope === scope && (!failure.automatic || failure.revision === revision) ? failure : null,
  };
}

function inlineDetail(entry: ChatEntry): ChatDetail {
  return { raw: entry.text, view: { kind: "raw", text: entry.text }, copy: entry.text };
}
