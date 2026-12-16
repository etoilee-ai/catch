import assert from "node:assert/strict";
import test from "node:test";
import { languageHref, preferredLocale } from "../src/i18n/locale.ts";
import { messages } from "../src/i18n/messages.ts";

test("browser language preference supports Chinese variants and ordered fallbacks", () => {
  for (const tag of ["zh", "zh-CN", "zh-TW", "zh-Hant", "ZH-hk"]) {
    assert.equal(preferredLocale([tag, "en-US"]), "zh");
  }
  assert.equal(preferredLocale(["en-GB", "zh-CN"]), "en");
  assert.equal(preferredLocale(["fr-FR", "zh-TW", "en"]), "zh");
  assert.equal(preferredLocale(["de"]), "en");
  assert.equal(preferredLocale([]), "en");
});

test("explicit saved choice wins, but invalid stored values do not become routes", () => {
  assert.equal(preferredLocale(["zh-CN"], "en"), "en");
  assert.equal(preferredLocale(["en-US"], "zh"), "zh");
  for (const saved of [null, undefined, "unknown", "//external.example"]) {
    assert.equal(preferredLocale(["zh-CN"], saved), "zh");
  }
});

test("switching language preserves the query and section within this site", () => {
  assert.equal(languageHref("/catch/", "en", "?source=github", "#find"), "/catch/en/?source=github#find");
  assert.equal(languageHref("/", "zh", "", ""), "/zh/");
});

test("both tables cover the same keys and the English copy is fully translated", () => {
  assert.deepEqual(Object.keys(messages.en).sort(), Object.keys(messages.zh).sort());
  for (const [key, value] of Object.entries(messages.en)) {
    assert.ok(value.trim(), `Missing English copy: ${key}`);
    assert.doesNotMatch(value, /[\u4e00-\u9fff]/u, `Chinese in English copy: ${key}`);
  }
});
