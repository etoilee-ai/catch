import { cleanup, fireEvent, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useBoardEscape } from "../src/features/projects/board/useBoardEscape";

afterEach(cleanup);

it.each(["", "query"])("ignores repeats before a fresh Escape with search %s", (search) => {
  const input = document.createElement("input");
  document.body.append(input);
  const clearSearch = vi.fn<() => void>();
  const closePane = vi.fn<() => void>();
  renderHook(() =>
    useBoardEscape({
      search,
      clearSearch,
      closePane,
      paneOpen: true,
      list: { current: null },
      searchField: { current: input },
    }),
  );
  expect(fireEvent.keyDown(input, { key: "Escape", repeat: true })).toBe(false);
  expect(clearSearch).not.toHaveBeenCalled();
  expect(closePane).not.toHaveBeenCalled();
  fireEvent.keyDown(input, { key: "Escape" });
  expect(clearSearch).toHaveBeenCalledTimes(search === "" ? 0 : 1);
  expect(closePane).toHaveBeenCalledTimes(search === "" ? 1 : 0);
  input.remove();
});
