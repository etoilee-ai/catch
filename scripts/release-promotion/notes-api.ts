import { setTimeout as delay } from "node:timers/promises";
import { validateSummary } from "./notes-data.ts";
import type { NotesSource, NotesSummary } from "./notes-data.ts";
import { instructions, promptVersion, summarySchema } from "./notes-prompt.ts";

export interface NotesConfig {
  baseUrl: string;
  model: string;
  apiKey: string;
}
export interface NotesGeneration {
  protocol: "responses";
  baseUrl: string;
  model: string;
  responseId: string;
  responseModel: string;
  promptVersion: number;
}
export interface NotesResult {
  summary: NotesSummary;
  generation: NotesGeneration;
}

export function notesConfig(env: NodeJS.ProcessEnv): NotesConfig {
  const names = ["RELEASE_NOTES_API_KEY", "RELEASE_NOTES_BASE_URL", "RELEASE_NOTES_MODEL"] as const;
  const missing = names.filter((name) => !env[name]?.trim());
  if (missing.length)
    throw new Error(`Missing release environment settings: ${missing.join(", ")}; see docs/release.md`);
  const base = new URL(env.RELEASE_NOTES_BASE_URL!.trim());
  if (base.protocol !== "https:" || base.username || base.password || base.search || base.hash)
    throw new Error(
      "RELEASE_NOTES_BASE_URL must be an HTTPS API root without credentials, query or fragment",
    );
  return {
    baseUrl: base.href.replace(/\/$/u, ""),
    model: env.RELEASE_NOTES_MODEL!.trim(),
    apiKey: env.RELEASE_NOTES_API_KEY!.trim(),
  };
}

interface Runtime {
  request?: typeof fetch;
  sleep?: (ms: number) => Promise<unknown>;
  timeoutMs?: number;
}
class Retryable extends Error {}

async function requestResponse(config: NotesConfig, data: string, runtime: Runtime): Promise<unknown> {
  const request = runtime.request ?? fetch;
  const sleep = runtime.sleep ?? delay;
  for (let attempt = 0; attempt < 3; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), runtime.timeoutMs ?? 90_000);
    let retry: boolean;
    try {
      let response: Response;
      try {
        response = await request(`${config.baseUrl}/responses`, {
          method: "POST",
          redirect: "error",
          signal: controller.signal,
          headers: { Authorization: `Bearer ${config.apiKey}`, "Content-Type": "application/json" },
          body: JSON.stringify({
            model: config.model,
            instructions,
            input: [{ role: "user", content: data }],
            store: false,
            max_output_tokens: 16_000,
            text: {
              format: {
                type: "json_schema",
                name: "catch_release_notes",
                strict: true,
                schema: summarySchema,
              },
            },
          }),
        });
      } catch {
        throw new Retryable("Release notes API timed out or could not be reached");
      }
      if (!response.ok) {
        await response.body?.cancel();
        const message = `Release notes API HTTP ${response.status}`;
        if ([408, 429].includes(response.status) || response.status >= 500) throw new Retryable(message);
        throw new Error(`${message}; check release environment API settings. Publishing stopped.`);
      }
      try {
        return await response.json();
      } catch {
        if (controller.signal.aborted) throw new Retryable("Release notes API response timed out");
        throw new Error("Release notes API returned invalid JSON. Publishing stopped.");
      }
    } catch (error) {
      retry = error instanceof Retryable;
      if (!retry) throw error;
      if (attempt === 2)
        throw new Error(
          `${(error as Error).message} after 3 attempts. Publishing stopped; see docs/release.md.`,
          { cause: error },
        );
    } finally {
      clearTimeout(timer);
    }
    await sleep(2_000 * 2 ** attempt);
  }
  throw new Error("Release notes API attempts exhausted");
}

export async function summarizeNotes(
  config: NotesConfig,
  sources: NotesSource[],
  runtime: Runtime = {},
): Promise<NotesResult> {
  const data = JSON.stringify({ commits: sources });
  if (Buffer.byteLength(data) > 1_000_000)
    throw new Error("Release notes source exceeds 1 MiB; provide reviewed manual notes");
  const response = (await requestResponse(config, data, runtime)) as {
    id?: unknown;
    model?: unknown;
    status?: unknown;
    error?: unknown;
    output?: { type: string; role?: string; content?: { type: string; text?: string }[] }[];
  } | null;
  if (
    !response ||
    response.status !== "completed" ||
    response.error ||
    typeof response.id !== "string" ||
    !response.id ||
    typeof response.model !== "string" ||
    !response.model ||
    !Array.isArray(response.output) ||
    response.output.some((item) => !item)
  )
    throw new Error("Release notes API returned an incomplete or invalid response. Publishing stopped.");
  const content = response.output
    .filter((item) => item.type === "message" && item.role === "assistant")
    .flatMap((item) => item.content ?? []);
  if (
    !content.length ||
    content.some((part) => !part || part.type !== "output_text" || typeof part.text !== "string")
  )
    throw new Error("Release notes API refused or returned invalid output. Publishing stopped.");
  let parsed: unknown;
  try {
    parsed = JSON.parse(content.map((part) => part.text).join(""));
  } catch {
    throw new Error("Release notes API returned invalid summary JSON. Publishing stopped.");
  }
  return {
    summary: validateSummary(parsed, sources),
    generation: {
      protocol: "responses",
      baseUrl: config.baseUrl,
      model: config.model,
      responseId: response.id,
      responseModel: response.model,
      promptVersion,
    },
  };
}
