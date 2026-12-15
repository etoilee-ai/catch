import { expect, it } from "vitest";
import { transcriptSource } from "../src/features/projects/conversation/useConversationSession";

const recorded = { locating: false, hasSession: true, waitingForRuntime: false };

it("waits for a fresh runtime list before falling back to a closed conversation", () => {
  expect(transcriptSource({ ...recorded, phase: undefined, waitingForRuntime: true })).toBe("waiting");
  expect(transcriptSource({ ...recorded, phase: undefined })).toBe("history");
});

it("keeps recorded IDs while locating a source or reconnecting to an existing session", () => {
  expect(transcriptSource({ ...recorded, phase: "running", locating: true })).toBe("history");
  expect(transcriptSource({ ...recorded, phase: "running" })).toBe("live");
  expect(transcriptSource({ ...recorded, phase: "occupied" })).toBe("history");
  expect(transcriptSource({ ...recorded, phase: "connecting" })).toBe("history");
  expect(transcriptSource({ ...recorded, phase: "connecting", hasSession: false })).toBe("live");
});
