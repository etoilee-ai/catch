import { describe, expect, it } from "vitest";

import { readState, type Read } from "../src/widgets/readState";

const busy = { kind: "store", reason: { code: "busy" }, retryable: true };
const read = (overrides: Partial<Read<string[]>>): Read<string[]> => ({
  data: undefined,
  error: null,
  isError: false,
  isFetching: false,
  ...overrides,
});
const never = () => false;

describe("readState", () => {
  it("decides nothing until the read answers", () => {
    expect(readState(read({ isFetching: true }), never)).toEqual({ kind: "reading" });
  });

  it("shows the first sync's progress rather than a failure while it runs", () => {
    const error = { kind: "no_data_yet" };
    expect(readState(read({ isError: true, error }), () => true)).toEqual({ kind: "first-sync" });
  });

  it("leaves a failure to the sync recovery only when the page explains it", () => {
    const failed = read({ isError: true, error: busy });
    expect(readState(failed, () => true)).toEqual({ kind: "after-sync", error: busy });
    expect(readState(failed, never)).toEqual({ kind: "failed", error: busy });
  });

  it("keeps data already read through a refresh, failed or running", () => {
    const data = ["a"];
    expect(readState(read({ data, isError: true, error: busy }), never)).toEqual({
      kind: "ready",
      data,
      refreshing: false,
    });
    expect(readState(read({ data, isFetching: true }), never)).toEqual({
      kind: "ready",
      data,
      refreshing: true,
    });
  });
});
