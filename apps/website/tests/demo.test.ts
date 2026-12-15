import assert from "node:assert/strict";
import test from "node:test";
import { messages } from "../src/i18n/messages.ts";
import { demoConversations, searchConversations } from "../src/scripts/demo-data.ts";

test("each demo finds original words and filenames in its own language", () => {
  for (const locale of ["zh", "en"] as const) {
    const t = messages[locale];
    const records = demoConversations(t);
    assert.equal(searchConversations(records, t.demoSearch).length, 1);
    assert.equal(searchConversations(records, t.hierarchyFile)[0].title, t.hierarchyTitle);
    assert.equal(searchConversations(records, "<script>").length, 0);
    assert.equal(searchConversations(records, "  ").length, records.length);
  }
  assert.equal(searchConversations(demoConversations(messages.en), "BREATHE").length, 1);
});
