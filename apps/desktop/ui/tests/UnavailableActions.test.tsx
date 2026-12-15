import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { testData } from "./fixture";
import { renderApp, settingsProjects } from "./renderApp";
import { createFakeApi } from "./support/fakeApi";
import { FilterMenu } from "../src/shared/FilterMenu";

afterEach(cleanup);

it("closes an open picker when disabled and requires a fresh press after it becomes available", () => {
  const choose = vi.fn<(value: string) => void>();
  const props = { options: [{ value: "a", label: "Project A" }], value: "a", onChange: choose };
  const { rerender } = render(<FilterMenu {...props} />);
  const picker = screen.getByRole("button", { name: "Project A" });
  fireEvent.click(picker);
  expect(screen.getByRole("menu")).toBeTruthy();
  rerender(<FilterMenu {...props} disabled />);
  expect(picker).toHaveProperty("disabled", true);
  expect(picker.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(picker);
  fireEvent.keyDown(picker, { key: "ArrowUp" });
  expect(screen.queryByRole("menu")).toBeNull();
  expect(choose).not.toHaveBeenCalled();
  rerender(<FilterMenu {...props} />);
  expect(screen.queryByRole("menu")).toBeNull();
  fireEvent.keyDown(picker, { key: "ArrowDown" });
  fireEvent.click(screen.getByRole("menuitemradio", { name: "Project A" }));
  expect(choose).toHaveBeenCalledExactlyOnceWith("a");
});

it("keeps the moving picker focused and guarded until a failure restores it", async () => {
  const api = createFakeApi(testData);
  let fail = (_error: Error) => {};
  const place = vi.fn<typeof api.placeSession>(
    () =>
      new Promise<void>((_resolve, reject) => {
        fail = reject;
      }),
  );
  renderApp(testData, "zh", { ...api, placeSession: place });
  const card = await settingsProjects();
  fireEvent.click(within(card).getByRole("button", { name: "归到项目" }));
  const conversations = await screen.findByRole("list", { name: "对话" });
  const picker = within(conversations).getByRole("button", { name: "归到项目" });
  fireEvent.click(picker);
  fireEvent.click(within(conversations).getByRole("menuitemradio", { name: "billing（~/work/billing）" }));
  await waitFor(() => expect(picker.getAttribute("aria-busy")).toBe("true"));
  expect(picker).toHaveProperty("disabled", false);
  expect(picker.getAttribute("aria-disabled")).toBe("true");
  expect(picker.getAttribute("aria-busy")).toBe("true");
  expect(document.activeElement).toBe(picker);
  fireEvent.click(picker);
  fireEvent.keyDown(picker, { key: "ArrowDown" });
  expect(within(conversations).queryByRole("menu")).toBeNull();
  expect(place).toHaveBeenCalledTimes(1);
  await act(async () => fail(new Error("move failed")));
  await waitFor(() => expect(picker.getAttribute("aria-disabled")).not.toBe("true"));
  expect(picker).toHaveProperty("disabled", false);
  expect(document.activeElement).toBe(picker);
  fireEvent.click(picker);
  expect(
    within(conversations).getByRole("menuitemradio", { name: "billing（~/work/billing）" }),
  ).toBeTruthy();
});
