import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Read } from "../src/widgets/readState";
import { useReadView } from "../src/widgets/ReadView";
import { SyncFailureContext, type SyncFailureInfo } from "../src/widgets/SyncFailure";
import { failedSync, testData } from "./fixture";
import { createFakeApi } from "./support/fakeApi";
import { renderWithProviders } from "./support/renderWithProviders";

afterEach(cleanup);

const sync = failedSync("no such table: idx.prompt_choice_alias");
const syncFailure: SyncFailureInfo = { ...sync, retrying: false };
const sameAsSync = { kind: "store", reason: sync.reason.reason, retryable: true };
const busy = { kind: "store", reason: { code: "busy" }, retryable: true };

type Options = Parameters<typeof useReadView>[1];

function View({
  read,
  options,
}: {
  read: Read<string> & { refetch: () => unknown };
  options?: Partial<Options>;
}) {
  const view = useReadView(read, { title: "读不到列表", reading: <p>skeleton</p>, ...options });
  if (!view.ready) {
    return (
      <>
        {view.shown}
        <output>{view.recovery === null ? "no recovery" : "recovery"}</output>
      </>
    );
  }
  return <p>{view.data}</p>;
}

function show(
  read: Partial<Read<string>>,
  options?: Partial<Options>,
  explained: SyncFailureInfo | null = null,
) {
  const refetch = vi.fn<() => unknown>();
  renderWithProviders(
    <SyncFailureContext.Provider value={explained}>
      <View
        read={{ data: undefined, error: null, isError: false, isFetching: false, refetch, ...read }}
        options={options}
      />
    </SyncFailureContext.Provider>,
    { api: createFakeApi(testData) },
  );
  return refetch;
}

describe("useReadView", () => {
  it("shows the skeleton until the read answers, then the data", () => {
    show({ isFetching: true });
    expect(screen.getByText("skeleton")).toBeTruthy();
    cleanup();
    show({ data: "rows", isError: true, error: busy });
    expect(screen.getByText("rows")).toBeTruthy();
  });

  it("shows the first sync's progress where the page has it, the skeleton otherwise", () => {
    const waiting = { isError: true, error: { kind: "no_data_yet" } };
    show(waiting);
    expect(screen.getByText("skeleton")).toBeTruthy();
    cleanup();
    show(waiting, { firstSync: <p>first sync</p> });
    expect(screen.getByText("first sync")).toBeTruthy();
  });

  it("says why a read failed and retries it", () => {
    const refetch = show({ isError: true, error: busy });
    expect(screen.getByText("读不到列表")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("shows the sync's recovery in place of a page's read the sync explains, and hands it to the page", () => {
    show({ isError: true, error: sameAsSync }, { syncFailure });
    expect(screen.getByText("暂时无法同步会话")).toBeTruthy();
    expect(screen.queryByText("读不到列表")).toBeNull();
    expect(screen.getByText("recovery")).toBeTruthy();
  });

  it("shows what a finished sync could not read in place of the failure it explains", () => {
    show({ isError: true, error: sameAsSync }, { syncFailure, incomplete: <p>incomplete</p> });
    expect(screen.getByText("incomplete")).toBeTruthy();
    expect(screen.getByText("no recovery")).toBeTruthy();
  });

  it("leaves a section's failure to the recovery its page shows, and reports it where the page shows none", () => {
    show({ isError: true, error: sameAsSync }, undefined, syncFailure);
    expect(screen.getByText("同步恢复后显示")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "重试" })).toBeNull();
    cleanup();
    show({ isError: true, error: sameAsSync });
    expect(screen.getByText("读不到列表")).toBeTruthy();
  });
});
