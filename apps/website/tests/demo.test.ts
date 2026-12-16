import assert from "node:assert/strict";
import test from "node:test";
import { messages } from "../src/i18n/messages.ts";
import { decision, demoConversations, searchConversations } from "../src/scripts/demo-data.ts";

for (const locale of ["zh", "en"] as const) {
  const t = messages[locale];
  const records = demoConversations(t);
  test(locale + " searches the document and both agents, with the quoted decision in its source", () => {
    const hits = searchConversations(records, " " + t.demoSearch.toUpperCase() + " ");
    assert.deepEqual(
      hits.map((hit) => hit.id),
      ["doc", "follow", "original"],
    );
    for (const hit of hits) assert.ok(hit.snippet.includes(t.demoSearch));
    assert.ok(hits[2].text.includes(decision(t)));
    for (const entry of records) if (entry.related) assert.ok(records.some((r) => r.id === entry.related));
  });
  test(locale + " matches filenames, replies and example terms as plain text", () => {
    assert.equal(searchConversations(records, t.originalFile)[0].id, "original");
    assert.equal(searchConversations(records, t.homeDoc)[0].id, "doc");
    assert.equal(searchConversations(records, t.sizeDoc)[0].id, "size");
    assert.equal(searchConversations(records, t.originalEnd)[0].snippet, t.originalEnd);
    for (const phrase of [t.login, t.poster, t.export])
      assert.ok(searchConversations(records, phrase).length > 0);
    assert.equal(searchConversations(records, "<script>").length, 0);
    assert.equal(searchConversations(records, "  ").length, records.length);
  });
}
