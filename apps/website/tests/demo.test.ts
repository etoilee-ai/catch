import assert from "node:assert/strict";
import test from "node:test";
import { messages } from "../src/i18n/messages.ts";
import { demoConversations, searchConversations } from "../src/scripts/demo-data.ts";

test("each demo finds original words and filenames in its own language", () => {
  for (const locale of ["zh", "en"] as const) {
    const t = messages[locale];
    const records = demoConversations(t);
    assert.deepEqual(
      searchConversations(records, t.demoSearch).map((doc) => doc.id),
      ["layout"],
    );
    for (const doc of records) assert.equal(doc.text.split(doc.match).length, 2);
    assert.equal(searchConversations(records, t.layoutDoc)[0].text, t.layoutPrompt);
    assert.equal(
      searchConversations(records, locale === "zh" ? "首页文案.md" : "Homepage copy.md")[0]?.text,
      t.layoutPrompt,
    );
    assert.equal(searchConversations(records, "<script>").length, 0);
    assert.equal(searchConversations(records, "  ").length, records.length);
  }
  assert.equal(searchConversations(demoConversations(messages.en), "LOG IN").length, 1);
});
