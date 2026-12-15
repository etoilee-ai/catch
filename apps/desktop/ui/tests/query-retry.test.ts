import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import { shouldRetryQuery } from "../src/api/api";

describe("typed query retries", () => {
  it("retries a temporary failure once and keeps the eventual result", async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: shouldRetryQuery, retryDelay: 0 } },
    });
    let attempts = 0;
    const result = await client.fetchQuery({
      queryKey: ["temporary"],
      queryFn: async () => {
        if (++attempts === 1)
          throw { kind: "store", reason: { code: "locked", path: "data" }, retryable: true };
        return "readable history";
      },
    });
    expect(result).toBe("readable history");
    expect(attempts).toBe(2);
    client.clear();
  });

  it.each([
    { kind: "failed", message: "newer schema", retryable: false },
    { kind: "store", reason: { code: "damaged", path: "archive.db" }, retryable: false },
    { kind: "failed", message: "damaged archive", retryable: false },
    { kind: "no_data_yet" },
    new Error("unclassified failure"),
  ])("does not automatically repeat a terminal or unclassified failure", async (error) => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: shouldRetryQuery, retryDelay: 0 } },
    });
    let attempts = 0;
    await expect(
      client.fetchQuery({
        queryKey: ["terminal"],
        queryFn: async () => {
          attempts++;
          throw error;
        },
      }),
    ).rejects.toBe(error);
    expect(attempts).toBe(1);
    client.clear();
  });

  it("bounds repeated temporary failures to two attempts", async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: shouldRetryQuery, retryDelay: 0 } },
    });
    let attempts = 0;
    const error = { kind: "failed", message: "disk full", retryable: true };
    await expect(
      client.fetchQuery({
        queryKey: ["temporary"],
        queryFn: async () => {
          attempts++;
          throw error;
        },
      }),
    ).rejects.toBe(error);
    expect(attempts).toBe(2);
    client.clear();
  });
});
