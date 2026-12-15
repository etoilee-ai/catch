import { expect, it } from "vitest";
import { changeExcerpt } from "../src/widgets/changeExcerpt";

function excerpt(lines: string[], path = "readme.md") {
  return changeExcerpt({
    path,
    record_id: "4",
    added: 1,
    removed: 1,
    truncated: false,
    masked: false,
    hunks: [lines],
  });
}

it("removes only display markup and preserves list punctuation outside Markdown", () => {
  expect(excerpt(["+## Why"])).toBe("Why");
  expect(excerpt(["-## Former heading"])).toBe("Former heading");
  expect(excerpt(["+- Final checks."])).toBe("Final checks.");
  expect(excerpt(["+- Final checks."], "sample.txt")).toBe("- Final checks.");
  expect(excerpt(["+##tag"])).toBe("##tag");
});

it("picks the changed sentence, including when only the ending was removed", () => {
  const prefix = "这一段保持不变。".repeat(18);
  expect(excerpt(["-" + prefix + "旧内容。", "+" + prefix + "新内容。后面还有其他句子。"])).toBe("新内容。");
  expect(excerpt(["-" + prefix + "删掉这句。", "+" + prefix])).toBe("这一段保持不变。");
  const setup = "Some context. ".repeat(12);
  expect(excerpt(["-" + setup + "Old text.", "+" + setup + "New text. Later."])).toBe("New text.");
  expect(excerpt(["+" + "🌊".repeat(120)])).toBe("🌊".repeat(100) + "…");
});

it("drops an unchanged command list that would push the result out of view", () => {
  const common = "build, format, script checks, dependency checks, ";
  const result = "UI checks and production build passed.";
  expect(
    excerpt(["-" + common + "tests passed.", "+" + common + result + " The next sentence is unrelated."]),
  ).toBe(result);
});
