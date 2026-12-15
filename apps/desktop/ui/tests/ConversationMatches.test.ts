import { expect, it } from "vitest";
import { messages } from "../src/features/projects/conversation/messages";
it("counts matches instead of distinct messages in English", () => {
  expect(messages.en.matchCount(1, 1)).toBe("1 / 1 match");
  expect(messages.en.matchCount(2, 5)).toBe("2 / 5 matches");
});
