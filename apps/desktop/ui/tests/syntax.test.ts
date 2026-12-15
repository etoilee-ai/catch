import { expect, it } from "vitest";
import { canHighlight, fileSyntaxLanguage, syntaxLanguage, syntaxLanguages } from "../src/lib/syntax";

it.each(syntaxLanguages)("recognizes the allowed language %s", (language) => {
  expect(syntaxLanguage(language)).toBe(language);
});
it.each([
  ["ts", "typescript"],
  ["JS", "javascript"],
  ["bash", "shellscript"],
  ["rs", "rust"],
  ["yml", "yaml"],
  ["cpp", "text"],
  ["constructor", "text"],
  ["__proto__", "text"],
  ["", "text"],
])("resolves fence %s without guessing", (label, want) => {
  expect(syntaxLanguage(label!)).toBe(want);
});
it.each([
  ["C:\\project\\中文.TSX", "tsx"],
  ["code.mjs", "javascript"],
  [".bashrc", "shellscript"],
  ["a.hpp", "text"],
  ["README", "text"],
  ["notes.txt", "text"],
])("resolves filename %s", (path, want) => {
  expect(fileSyntaxLanguage(path!)).toBe(want);
});
it("bounds characters, logical lines and line length before any grammar work", () => {
  expect(canHighlight("中文🙂\r\n".repeat(50))).toBe(true);
  expect(canHighlight("x\r".repeat(2000))).toBe(false);
  expect(canHighlight("x\r\n".repeat(1999))).toBe(true);
  expect(canHighlight("x".repeat(2001))).toBe(false);
  expect(canHighlight(("x".repeat(1000) + "\n").repeat(100))).toBe(false);
});
