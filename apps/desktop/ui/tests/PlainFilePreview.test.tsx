import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ComponentProps, ReactNode } from "react";
import { VirtualizedFile } from "@pierre/diffs";
import type { File } from "@pierre/diffs/react";
import { PlainFilePreview } from "../src/shared/PlainFilePreview";

const fileProps = vi.hoisted(() => vi.fn<(props: ComponentProps<typeof File>) => void>());
vi.mock("@pierre/diffs/react", () => ({
  Virtualizer: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  File: (props: ComponentProps<typeof File>) => {
    fileProps(props);
    return <div data-testid="file">{props.file.contents}</div>;
  },
}));
afterEach(() => {
  cleanup();
  fileProps.mockClear();
});

it("loads a read-only plain file with a controlled relative selection", async () => {
  render(<PlainFilePreview path="测试.ts" text={"汉👩‍💻é🙂\r\n\rnext"} firstLine={68} selectedLine={69} />);
  await screen.findByTestId("file");
  expect(fileProps.mock.lastCall?.[0]).toMatchObject({
    file: { name: "测试.ts", contents: "汉👩‍💻é🙂\r\n\rnext", lang: "text" },
    selectedLines: { start: 2, end: 2 },
    disableWorkerPool: true,
    options: { disableFileHeader: true, preferredHighlighter: "shiki-js", overflow: "scroll" },
  });
});

it.each(["", "x\r\n", "x\r", "x\n"])("keeps the file and final empty line intact: %j", async (text) => {
  render(<PlainFilePreview path="empty.txt" text={text} selectedLine={text ? 2 : 1} />);
  await screen.findByTestId("file");
  expect(fileProps.mock.lastCall?.[0].file.contents).toBe(text);
  expect(fileProps.mock.lastCall?.[0].selectedLines).toEqual({ start: text ? 2 : 1, end: text ? 2 : 1 });
});

it("does not select a line without a confirmed visible reference", async () => {
  render(<PlainFilePreview path="large.txt" text={"中文\n".repeat(50_000)} />);
  await screen.findByTestId("file");
  expect(fileProps.mock.lastCall?.[0].selectedLines).toBeNull();
});

it("keeps artifact line wrapping while references scroll horizontally", async () => {
  render(<PlainFilePreview path="notes.txt" text="方案" wrap />);
  await screen.findByTestId("file");
  expect(fileProps.mock.lastCall?.[0].options?.overflow).toBe("wrap");
});

it("keeps valid metrics when the first virtual row is recycled before the next frame", async () => {
  render(<PlainFilePreview path="plan.html" text={"方案\n".repeat(400)} wrap />);
  const host = await screen.findByTestId("file");
  const shadow = host.attachShadow({ mode: "open" });
  const row = document.createElement("div");
  row.dataset.line = "1";
  row.style.lineHeight = "19.2px";
  shadow.append(row);
  const setMetrics = vi.fn<VirtualizedFile["setMetrics"]>();
  const instance = Object.assign(
    Object.create(VirtualizedFile.prototype) as VirtualizedFile<unknown, unknown>,
    { setMetrics },
  );
  fileProps.mock.lastCall![0].options!.onPostRender!(host, instance, "mount");
  row.remove();
  row.style.removeProperty("line-height");
  await new Promise(requestAnimationFrame);
  expect(setMetrics).toHaveBeenCalledWith({ lineHeight: 19.2 });
});
