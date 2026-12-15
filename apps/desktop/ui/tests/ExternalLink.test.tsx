import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { createFakeApi } from "./support/fakeApi";
import { ExternalLinkProblem, useExternalLink } from "../src/widgets/ExternalLink";
import { testData } from "./fixture";
import { renderWithProviders } from "./support/renderWithProviders";

afterEach(cleanup);
function Links() {
  const { openLink, problem } = useExternalLink();
  return (
    <>
      <button onClick={() => openLink("https://first.example.test")}>first</button>
      <button onClick={() => openLink("https://second.example.test")}>second</button>
      <ExternalLinkProblem problem={problem} />
    </>
  );
}

it("only the latest navigation failure owns the shared feedback and a new click clears it", async () => {
  const api = createFakeApi(testData);
  const fail: ((error: Error) => void)[] = [];
  vi.spyOn(api, "openExternalUrl").mockImplementation(
    () =>
      new Promise<void>((_resolve, reject) => {
        fail.push(reject);
      }),
  );
  renderWithProviders(<Links />, { api });
  fireEvent.click(screen.getByRole("button", { name: "first" }));
  fireEvent.click(screen.getByRole("button", { name: "second" }));
  await act(async () => fail[0]!(new Error("stale browser failure")));
  expect(screen.queryByRole("alert")).toBeNull();
  await act(async () => fail[1]!(new Error("latest browser failure")));
  expect(screen.getByRole("alert").textContent).toContain("没能打开链接");
  fireEvent.click(screen.getByRole("button", { name: "详情" }));
  expect(screen.getByText("latest browser failure")).toBeTruthy();
  expect(screen.queryByText("stale browser failure")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "first" }));
  expect(screen.queryByRole("alert")).toBeNull();
});
