import { createServer } from "node:http";

/** One scripted model response: words for the user, or one tool call the CLI runs for real. */
export type Step = { text: string } | { tool: string; input: Record<string, unknown> };

/** Each turn's marker keys the responses its requests receive, in order. */
export type Script = Record<string, Step[]>;

const maximumBody = 4 * 1024 * 1024;
const maximumRequests = 40;

function anthropic(step: Step, id: string, call: string) {
  const block =
    "text" in step
      ? [
          { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
          { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: step.text } },
        ]
      : [
          {
            type: "content_block_start",
            index: 0,
            content_block: { type: "tool_use", id: call, name: step.tool, input: {} },
          },
          {
            type: "content_block_delta",
            index: 0,
            delta: { type: "input_json_delta", partial_json: JSON.stringify(step.input) },
          },
        ];
  return [
    {
      type: "message_start",
      message: {
        id,
        type: "message",
        role: "assistant",
        model: "catch-format",
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 0 },
      },
    },
    ...block,
    { type: "content_block_stop", index: 0 },
    {
      type: "message_delta",
      delta: { stop_reason: "text" in step ? "end_turn" : "tool_use", stop_sequence: null },
      usage: { output_tokens: 1 },
    },
    { type: "message_stop" },
  ];
}

function responses(step: Step, id: string, call: string) {
  const item =
    "text" in step
      ? {
          type: "message",
          id: `msg_${id}`,
          role: "assistant",
          status: "completed",
          content: [{ type: "output_text", text: step.text, annotations: [] }],
        }
      : {
          type: "function_call",
          id: `fc_${id}`,
          call_id: call,
          name: step.tool,
          arguments: JSON.stringify(step.input),
        };
  return [
    { type: "response.created", response: { id, status: "in_progress" } },
    { type: "response.output_item.done", output_index: 0, item },
    {
      type: "response.completed",
      response: {
        id,
        status: "completed",
        output: [item],
        usage: {
          input_tokens: 1,
          output_tokens: 1,
          total_tokens: 2,
          input_tokens_details: { cached_tokens: 0 },
          output_tokens_details: { reasoning_tokens: 0 },
        },
      },
    },
  ];
}

/**
 * A request belongs to whatever was written last in the history the CLI resends: a turn's marker,
 * or the result of a call this model issued, which continues the turn that issued it.
 */
function turnOf(script: Script, calls: Map<string, string>, history: unknown[]) {
  const serialized = JSON.stringify(history);
  let newest: { turn: string; at: number } | undefined;
  const candidates = [
    ...Object.keys(script).map((marker) => [marker, marker] as const),
    ...[...calls].map(([call, turn]) => [JSON.stringify(call), turn] as const),
  ];
  for (const [text, turn] of candidates) {
    const at = serialized.lastIndexOf(text);
    if (at >= 0 && (!newest || at > newest.at)) newest = { turn, at };
  }
  return newest?.turn;
}

/** A marker inside another marker or a scripted response would route a request to the wrong turn. */
function checkMarkers(script: Script) {
  const markers = Object.keys(script);
  const texts = Object.values(script)
    .flat()
    .map((step) => ("text" in step ? step.text : ""));
  for (const marker of markers) {
    if (
      markers.some((other) => other !== marker && other.includes(marker)) ||
      texts.some((text) => text.includes(marker))
    )
      throw new Error(`ambiguous marker ${marker}`);
  }
}

export async function fakeModel(script: Script) {
  checkMarkers(script);
  const pending = new Map(Object.entries(script).map(([marker, steps]) => [marker, [...steps]]));
  const calls = new Map<string, string>();
  const failures: string[] = [];
  let requests = 0;
  let completions = 0;
  const trace: Record<string, unknown>[] = [];
  const server = createServer(async (request, response) => {
    try {
      if (++requests > maximumRequests) throw new Error("too many requests");
      if (!request.url?.startsWith("/") || request.url.startsWith("//"))
        throw new Error("absolute request URL refused");
      const path = new URL(request.url, "http://127.0.0.1").pathname;
      if (request.method === "HEAD" && path === "/api/hello") {
        response.writeHead(204).end();
        return;
      }
      if (
        request.method !== "POST" ||
        !["/v1/messages", "/v1/messages/count_tokens", "/v1/responses"].includes(path)
      )
        throw new Error(`unexpected request: ${request.method} ${path}`);
      let body = "";
      for await (const chunk of request) {
        body += chunk;
        if (Buffer.byteLength(body) > maximumBody) throw new Error("request body too large");
      }
      const parsed = JSON.parse(body) as Record<string, unknown>;
      if (path === "/v1/messages/count_tokens") {
        response.writeHead(200, { "content-type": "application/json" }).end('{"input_tokens":1}');
        return;
      }
      const history = (path === "/v1/messages" ? parsed.messages : parsed.input) as unknown[];
      if (!Array.isArray(history)) throw new Error("request without a message history");
      trace.push({
        path,
        model: parsed.model === "catch-format" ? "configured" : "other",
        max_tokens: typeof parsed.max_tokens === "number" ? parsed.max_tokens : undefined,
        stream: typeof parsed.stream === "boolean" ? parsed.stream : undefined,
        systemBytes: JSON.stringify(parsed.system)?.length ?? 0,
        titleInstruction: /title/iu.test(JSON.stringify(parsed.system) ?? ""),
        history: history.slice(-3).map((message) => ({
          bytes: JSON.stringify(message).length,
          hasMarker: Object.keys(script).some((marker) => JSON.stringify(message).includes(marker)),
        })),
      });
      const marker = turnOf(script, calls, history);
      if (marker === undefined) throw new Error("no scripted turn for this request");
      const step = pending.get(marker)!.shift();
      if (!step) throw new Error(`unexpected extra model completion for ${marker}`);
      const id = `${++completions}`;
      const call = `call_catch_${id}`;
      if ("tool" in step) calls.set(call, marker);
      const events =
        path === "/v1/messages" ? anthropic(step, `msg_${id}`, call) : responses(step, `resp_${id}`, call);
      response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
      response.end(
        events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""),
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      failures.push(message);
      response
        .writeHead(400, { "content-type": "application/json" })
        .end(JSON.stringify({ error: { message } }));
    }
  });
  server.requestTimeout = 10_000;
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("missing localhost listener");
  return {
    url: `http://127.0.0.1:${address.port}`,
    trace,
    verify() {
      if (failures.length) throw new Error(failures.join("; "));
      const unanswered = [...pending].filter(([, steps]) => steps.length).map(([marker]) => marker);
      if (unanswered.length) throw new Error(`scripted turns not reached: ${unanswered.join(", ")}`);
    },
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    },
  };
}
