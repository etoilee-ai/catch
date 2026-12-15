import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, it } from "vitest";

import { FilterMenu } from "../src/shared/FilterMenu";
import { SegmentedControl } from "../src/shared/SegmentedControl";

afterEach(cleanup);

const options = [
  { value: "all", label: "全部" },
  { value: "alpha", label: "Alpha" },
  { value: "beta", label: "Beta" },
];

function Filter({ searchable = false }: { searchable?: boolean }) {
  const [value, setValue] = useState("all");
  return (
    <FilterMenu
      options={options}
      value={value}
      onChange={setValue}
      searchLabel={searchable ? "查找项目" : undefined}
    />
  );
}

it("opens a filter from either arrow key, navigates its choices and restores focus after choosing", () => {
  render(<Filter />);
  const trigger = screen.getByRole("button", { name: "全部" });
  trigger.focus();
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  const all = screen.getByRole("menuitemradio", { name: "全部" });
  expect(document.activeElement).toBe(all);
  fireEvent.keyDown(all, { key: "ArrowDown" });
  expect(document.activeElement).toBe(screen.getByRole("menuitemradio", { name: "Alpha" }));
  fireEvent.keyDown(document.activeElement!, { key: "End" });
  const beta = screen.getByRole("menuitemradio", { name: "Beta" });
  expect(document.activeElement).toBe(beta);
  fireEvent.click(beta);
  expect(screen.queryByRole("menu")).toBeNull();
  expect(trigger.textContent).toBe("Beta");
  expect(document.activeElement).toBe(trigger);
  fireEvent.keyDown(trigger, { key: "ArrowUp" });
  expect(document.activeElement).toBe(screen.getByRole("menuitemradio", { name: "Beta" }));
  fireEvent.keyDown(document.activeElement!, { key: "Home" });
  expect(document.activeElement).toBe(screen.getByRole("menuitemradio", { name: "全部" }));
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  expect(screen.queryByRole("menu")).toBeNull();
  expect(document.activeElement).toBe(trigger);
});

it("keeps typing in a searchable filter, then moves through only the matching options", () => {
  render(<Filter searchable />);
  const trigger = screen.getByRole("button", { name: "全部" });
  fireEvent.click(trigger);
  const search = screen.getByRole("searchbox", { name: "查找项目" });
  expect(document.activeElement).toBe(search);
  fireEvent.change(search, { target: { value: "beta" } });
  fireEvent.keyDown(search, { key: "ArrowDown", isComposing: true });
  expect(document.activeElement).toBe(search);
  fireEvent.keyDown(search, { key: "ArrowDown" });
  expect(document.activeElement).toBe(screen.getByRole("menuitemradio", { name: "Beta" }));
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  fireEvent.click(trigger);
  expect(screen.getByRole("searchbox")).toHaveProperty("value", "");
  expect(screen.getAllByRole("menuitemradio")).toHaveLength(3);
});

function Segments() {
  const [value, setValue] = useState("all");
  return <SegmentedControl label="范围" options={options} value={value} onChange={setValue} />;
}

it.each(["altKey", "ctrlKey", "metaKey", "shiftKey"])(
  "preserves %s navigation in a filter search field",
  (modifier) => {
    render(<Filter searchable />);
    fireEvent.click(screen.getByRole("button", { name: "全部" }));
    const search = screen.getByRole("searchbox");
    expect(fireEvent.keyDown(search, { key: "ArrowDown", [modifier]: true })).toBe(true);
    expect(document.activeElement).toBe(search);
  },
);

it.each(["altKey", "ctrlKey", "metaKey", "shiftKey"])(
  "preserves %s navigation instead of changing a choice",
  (modifier) => {
    render(<Segments />);
    const all = screen.getByRole("radio", { name: "全部" });
    all.focus();
    expect(fireEvent.keyDown(all, { key: "ArrowRight", [modifier]: true })).toBe(true);
    expect(document.activeElement).toBe(all);
    expect(all.getAttribute("aria-checked")).toBe("true");
  },
);

it("moves a radio group's selection and single Tab stop together, including wrapping and Home/End", () => {
  render(<Segments />);
  const all = screen.getByRole("radio", { name: "全部" });
  all.focus();
  fireEvent.keyDown(all, { key: "ArrowRight" });
  const alpha = screen.getByRole("radio", { name: "Alpha", checked: true });
  expect(document.activeElement).toBe(alpha);
  expect(alpha.tabIndex).toBe(0);
  expect(all.tabIndex).toBe(-1);
  fireEvent.keyDown(alpha, { key: "End" });
  expect(document.activeElement).toBe(screen.getByRole("radio", { name: "Beta", checked: true }));
  fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
  expect(document.activeElement).toBe(all);
  fireEvent.keyDown(all, { key: "ArrowUp" });
  fireEvent.keyDown(document.activeElement!, { key: "Home" });
  expect(document.activeElement).toBe(all);
  expect(screen.getAllByRole("radio").filter((button) => button.tabIndex === 0)).toEqual([all]);
});
