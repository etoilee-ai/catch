import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { createFakeApi } from "./support/fakeApi";
import { ReadError } from "../src/widgets/ReadError";
import { testData } from "./fixture";
import { expectTechnicalDetails } from "./support/technicalDetails";
import { renderWithProviders } from "./support/renderWithProviders";

afterEach(cleanup);

const locked = { kind: "store", reason: { code: "system", detail: "database is locked" }, retryable: true };

it("ends the sentence with 「详情」, which opens the system's own words below it", () => {
  renderWithProviders(<ReadError title="读不到项目" error={locked} onRetry={() => {}} />, {
    api: createFakeApi(testData),
  });
  const toggle = screen.getByRole("button", { name: "详情" });
  expect(toggle.parentElement!.className).toBe("state-body");
  expectTechnicalDetails("database is locked");
});

it("copies the system's own words as they came", async () => {
  const copyText = vi.fn<(text: string) => Promise<void>>(async () => {});
  renderWithProviders(<ReadError title="读不到项目" error={locked} onRetry={() => {}} />, {
    api: { ...createFakeApi(testData), copyText },
  });
  fireEvent.click(screen.getByRole("button", { name: "详情" }));
  fireEvent.click(screen.getByRole("button", { name: "复制" }));
  expect(copyText).toHaveBeenCalledWith("database is locked");
  expect(await screen.findByRole("button", { name: "已复制" })).toBeTruthy();
});

it("has no 「详情」 when the failure has no words of its own", () => {
  renderWithProviders(
    <ReadError title="读不到项目" error={{ kind: "failed", message: "" }} onRetry={() => {}} />,
    { api: createFakeApi(testData) },
  );
  expect(screen.queryByRole("button", { name: "详情" })).toBeNull();
});

it("says a copy failed and offers it again, and confirms only the text that was copied", async () => {
  let fail = true;
  const copyText = vi.fn<(text: string) => Promise<void>>(async () => {
    if (fail) throw { kind: "failed", message: "clipboard busy", retryable: true };
  });
  const api = { ...createFakeApi(testData), copyText };
  const view = renderWithProviders(<ReadError title="读不到项目" error={locked} onRetry={() => {}} />, {
    api,
  });
  fireEvent.click(screen.getByRole("button", { name: "详情" }));
  fireEvent.click(screen.getByRole("button", { name: "复制" }));
  fireEvent.click(await screen.findByRole("button", { name: "没能复制，再试一次" }));
  fail = false;
  fireEvent.click(screen.getByRole("button", { name: "没能复制，再试一次" }));
  expect(await screen.findByRole("button", { name: "已复制" })).toBeTruthy();

  const busy = { kind: "store", reason: { code: "system", detail: "disk I/O error" }, retryable: true };
  view.rerender(<ReadError title="读不到项目" error={busy} onRetry={() => {}} />);
  expect(screen.getByRole("button", { name: "复制" })).toBeTruthy();
});
