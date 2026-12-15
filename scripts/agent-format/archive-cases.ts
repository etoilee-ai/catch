// Synthetic cases exercise the archive independently of the CLI recordings.
import type { SessionStoreEntry } from "@anthropic-ai/claude-agent-sdk";

export const session = "00000000-0000-4000-8000-000000000237";
export const entry = (
  uuid: string,
  parentUuid: string | null,
  type = "user",
  content: unknown = "same words",
): SessionStoreEntry => ({
  uuid,
  parentUuid,
  sessionId: session,
  type,
  message: { role: type, content },
});
export const queued = (
  uuid: string,
  parentUuid: string,
  fields: Record<string, unknown> = {},
): SessionStoreEntry => ({
  uuid,
  parentUuid,
  sessionId: session,
  type: "attachment",
  attachment: {
    type: "queued_command",
    origin: { kind: "human" },
    prompt: "same words",
    source_uuid: "input",
    delivery_id: "delivery",
    ...fields,
  },
});
export interface Scenario {
  name: string;
  entries: SessionStoreEntry[];
  selected: string[];
  prompts: number;
}
const first = entry("first", null);
const reply = (parent: string) => entry("reply", parent, "assistant", [{ type: "text", text: "reply" }]);
export const scenarios: Scenario[] = [
  {
    name: "shared input identity",
    entries: [first, queued("q1", "first"), queued("q2", "q1"), reply("q2")],
    selected: ["first", "input", "reply"],
    prompts: 3,
  },
  {
    name: "distinct identities same words",
    entries: [
      first,
      queued("q1", "first"),
      queued("q2", "q1", { source_uuid: "second-input", delivery_id: "second-delivery" }),
      reply("q2"),
    ],
    selected: ["first", "input", "second-input", "reply"],
    prompts: 3,
  },
  {
    name: "absent identities stay absent",
    entries: [
      first,
      queued("q1", "first", { source_uuid: undefined, delivery_id: undefined }),
      queued("q2", "q1", { source_uuid: undefined, delivery_id: undefined }),
      reply("q2"),
    ],
    selected: ["first", "q1", "q2", "reply"],
    prompts: 3,
  },
  {
    name: "delivery removal selects the delivered copy",
    entries: [
      first,
      queued("q1", "first"),
      queued("q2", "q1", { source_uuid: "second-input" }),
      { type: "queue-operation", operation: "remove", reason: "absorbed_mid_turn", deliveryId: "delivery" },
      reply("q2"),
    ],
    selected: ["first", "second-input", "reply"],
    prompts: 3,
  },
  {
    name: "materialized input identity",
    entries: [first, queued("q1", "first"), entry("input", "q1"), reply("input")],
    selected: ["first", "input", "reply"],
    prompts: 3,
  },
  {
    name: "rewound branch",
    entries: [first, entry("abandoned", "first"), reply("first")],
    selected: ["first", "reply"],
    prompts: 2,
  },
  {
    name: "unattributed notification",
    entries: [first, queued("q1", "first", { origin: undefined, isMeta: true }), reply("q1")],
    selected: ["first", "reply"],
    prompts: 1,
  },
  {
    name: "injection marker (historical classification divergence kept)",
    entries: [first, queued("q1", "first", { isMeta: true }), reply("q1")],
    selected: ["first", "reply"],
    prompts: 2,
  },
  {
    name: "forwarded intent (historical classification divergence kept)",
    entries: [
      first,
      queued("q1", "first", { forwardedIntent: { lineage: "lineage", source: "relay" } }),
      reply("q1"),
    ],
    selected: ["first", "reply"],
    prompts: 2,
  },
  ...["notification", [{ type: "text", text: "notification" }]].map((prompt): Scenario => ({
    name: "unattributed delivered notification (not a Catch prompt)",
    entries: [first, queued("q1", "first", { origin: undefined, prompt }), reply("q1")],
    selected: ["first", "input", "reply"],
    prompts: 1,
  })),
  {
    name: "mixed metadata without delivery identity",
    entries: [
      first,
      queued("q1", "first", { delivery_id: undefined, futureFlag: "one" }),
      queued("q2", "q1", { delivery_id: undefined, futureFlag: "two" }),
      { type: "queue-operation", operation: "remove", reason: "absorbed_mid_turn", commandUuid: "input" },
      reply("q2"),
    ],
    selected: ["first", "input", "reply"],
    prompts: 3,
  },
  {
    name: "structural attachment",
    entries: [
      first,
      { ...queued("q1", "first"), attachment: { type: "hook_success", content: "private hook output" } },
      reply("q1"),
    ],
    selected: ["first", "reply"],
    prompts: 1,
  },
  {
    name: "tool result is not human speech",
    entries: [
      first,
      entry("tool", "first", "user", [
        { type: "tool_result", tool_use_id: "tool-id", content: "private tool output" },
      ]),
      reply("tool"),
    ],
    selected: ["first", "tool", "reply"],
    prompts: 1,
  },
  ...["image", "document"].map((type): Scenario => ({
    name: `${type} queued blocks`,
    entries: [
      first,
      queued("q1", "first", {
        prompt: [
          { type: "text", text: "same words" },
          { type, source: { type: "base64", data: "private media bytes" } },
        ],
      }),
      reply("q1"),
    ],
    selected: ["first", "input", "reply"],
    prompts: 2,
  })),
  ...["preservedSegment", "preservedMessages"].map((kind): Scenario => ({
    name: kind,
    entries: [
      first,
      entry("retained", "first"),
      {
        uuid: "boundary",
        parentUuid: null,
        sessionId: session,
        type: "system",
        subtype: "compact_boundary",
        compactMetadata: {
          [kind]:
            kind === "preservedSegment"
              ? { headUuid: "retained", tailUuid: "retained", anchorUuid: "summary" }
              : { uuids: ["retained"], anchorUuid: "summary" },
        },
      },
      { ...entry("summary", "boundary"), isCompactSummary: true },
      reply("summary"),
    ],
    selected: ["summary", "retained", "reply"],
    prompts: 2,
  })),
  {
    name: "missing parent is partial",
    entries: [first, entry("tail", "missing"), reply("tail")],
    selected: ["tail", "reply"],
    prompts: 2,
  },
  { name: "cycle can be empty", entries: [entry("a", "b"), entry("b", "a")], selected: [], prompts: 2 },
];

/** Deterministic identity/delivery/branch combinations; no empirical error-rate claim. */
export function generated(seed: number): Scenario {
  const count = 2 + (seed % 5);
  const distinct = seed % 2 === 0;
  const entries = [first];
  const selected = ["first"];
  for (let i = 0; i < count; i++) {
    const identity = distinct ? `input-${seed}-${i}` : `input-${seed}`;
    entries.push(
      queued(`q${i}`, i === 0 ? "first" : `q${i - 1}`, {
        source_uuid: identity,
        delivery_id: `delivery-${seed}-${i % 2}`,
        prompt: seed % 3 === 0 ? [{ type: "text", text: "same words" }] : "same words",
      }),
    );
    if (!selected.includes(identity)) selected.push(identity);
  }
  if (seed % 7 === 0) {
    entries.push({
      type: "queue-operation",
      operation: "remove",
      reason: "absorbed_mid_turn",
      deliveryId: `delivery-${seed}-0`,
    });
    if (distinct) {
      const lastEven = count - 1 - ((count - 1) % 2);
      for (let i = 0; i < lastEven; i += 2) selected.splice(selected.indexOf(`input-${seed}-${i}`), 1);
    }
  }
  if (seed % 4 === 0) entries.push(entry("abandoned", `q${count - 1}`, "assistant", "abandoned"));
  entries.push(reply(`q${count - 1}`));
  selected.push("reply");
  return { name: `generated-${seed}`, entries, selected, prompts: count + 1 };
}
