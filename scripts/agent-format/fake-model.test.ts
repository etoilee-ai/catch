import assert from "node:assert/strict";
import { request } from "node:http";
import test from "node:test";
import { fakeModel, type Script } from "./fake-model.ts";

const script: Script = {
  CATCH_A: [{ text: "REPLY_A" }],
  CATCH_B: [{ tool: "Write", input: { file_path: "/w/note.txt" } }, { text: "REPLY_B" }],
  CATCH_C: [{ text: "REPLY_C" }],
};

test("offline model diagnostics retain only enums and counts, never request bodies or authentication", async () => {
  const server = await fakeModel({ CATCH_A: [{ text: "REPLY_A" }] });
  try {
    await post(server.url + "/v1/messages", {
      model: "private-model",
      system: "private-instructions",
      max_tokens: "private-token",
      stream: "private-option",
      api_key: "private-key",
      messages: [{ role: "user", content: "CATCH_A private-body" }],
    });
    server.verify();
    const trace = JSON.stringify(server.trace);
    for (const value of [
      "private-model",
      "private-instructions",
      "private-token",
      "private-option",
      "private-key",
      "private-body",
      "CATCH_A",
    ])
      assert.ok(!trace.includes(value), value);
    assert.ok(trace.includes('"hasMarker":true'));
  } finally {
    await server.close();
  }
});

async function post(url: string, body: unknown) {
  const response = await fetch(url, { method: "POST", body: JSON.stringify(body) });
  return { status: response.status, text: await response.text() };
}

const protocols = {
  "/v1/messages?beta=true": {
    user: (text: string) => ({ role: "user", content: text }),
    reply: (text: string) => ({ role: "assistant", content: [{ type: "text", text }] }),
    call: (id: string) => ({
      role: "assistant",
      content: [{ type: "tool_use", id, name: "Write", input: {} }],
    }),
    result: (id: string) => ({
      role: "user",
      content: [{ type: "tool_result", tool_use_id: id, content: "ok" }],
    }),
    history: (items: unknown[]) => ({ messages: items }),
    done: "message_stop",
  },
  "/v1/responses": {
    user: (text: string) => ({ role: "user", content: [{ type: "input_text", text }] }),
    reply: (text: string) => ({ role: "assistant", content: [{ type: "output_text", text }] }),
    call: (id: string) => ({ type: "function_call", call_id: id, name: "Write", arguments: "{}" }),
    result: (id: string) => ({ type: "function_call_output", call_id: id, output: "ok" }),
    history: (items: unknown[]) => ({ input: items }),
    done: "response.completed",
  },
};

test("resumed turns get their own steps and a tool result continues the turn that called the tool", async () => {
  for (const [path, protocol] of Object.entries(protocols)) {
    const server = await fakeModel(script);
    try {
      const history: unknown[] = [protocol.user("CATCH_A")];
      const first = await post(server.url + path, protocol.history(history));
      assert.ok(first.text.includes("REPLY_A") && first.text.includes(protocol.done));
      history.push(protocol.reply("REPLY_A"), protocol.user("CATCH_B"));
      const call = await post(server.url + path, protocol.history(history));
      const id = /"(call_catch_\d+)"/.exec(call.text)?.[1];
      assert.ok(id && call.text.includes('"Write"'), path);
      history.push(protocol.call(id), protocol.result(id));
      assert.ok((await post(server.url + path, protocol.history(history))).text.includes("REPLY_B"));
      // A later turn's marker follows the answered call, as a compaction request does.
      history.push(protocol.reply("REPLY_B"), protocol.user("CATCH_C"));
      assert.ok((await post(server.url + path, protocol.history(history))).text.includes("REPLY_C"));
      server.verify();
    } finally {
      await server.close();
    }
  }
});

test("a request outside the script or beyond a turn's steps fails the recording", async () => {
  const server = await fakeModel(script);
  try {
    const unrelated = await post(server.url + "/v1/messages", { messages: [{ role: "user", content: "x" }] });
    assert.equal(unrelated.status, 400);
    const again = { messages: [{ role: "user", content: "CATCH_A" }] };
    assert.equal((await post(server.url + "/v1/messages", again)).status, 200);
    assert.equal((await post(server.url + "/v1/messages", again)).status, 400);
    assert.throws(() => server.verify(), /no scripted turn.*unexpected extra model completion for CATCH_A/);
  } finally {
    await server.close();
  }
});

test("a scripted turn the CLI never reached fails the recording", async () => {
  const server = await fakeModel(script);
  try {
    assert.throws(() => server.verify(), /scripted turns not reached: CATCH_A, CATCH_B, CATCH_C/);
  } finally {
    await server.close();
  }
});

test("a marker that another marker or a reply contains is refused", async () => {
  await assert.rejects(fakeModel({ CATCH_A: [{ text: "x" }], CATCH_AB: [{ text: "y" }] }), /CATCH_A/);
  await assert.rejects(fakeModel({ CATCH_A: [{ text: "CATCH_A done" }] }), /CATCH_A/);
});

test("an unexpected route fails the recording even when the CLI ignores it", async () => {
  const server = await fakeModel(script);
  try {
    const response = await fetch(server.url + "/unexpected");
    assert.equal(response.status, 400);
    assert.throws(() => server.verify(), /unexpected request/);
  } finally {
    await server.close();
  }
});

test("absolute request URLs are refused without forwarding them", async () => {
  const server = await fakeModel(script);
  try {
    const status = await new Promise<number | undefined>((resolve, reject) => {
      const client = request(server.url, { path: "http://example.invalid/v1/messages" }, (response) => {
        response.resume();
        resolve(response.statusCode);
      });
      client.on("error", reject);
      client.end();
    });
    assert.equal(status, 400);
    assert.throws(() => server.verify(), /absolute request URL refused/);
  } finally {
    await server.close();
  }
});
