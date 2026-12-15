import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import type { ArtifactPreview } from "../src/api";
import { testData } from "./fixture";
import { openProject, renderApp } from "./renderApp";
import { createFakeApi, type FakeData } from "./support/fakeApi";

afterEach(cleanup);

const DOCUMENT = "/Users/dev/work/storefront/docs/Safari 白屏排查.md";
const PAGE = "/Users/dev/work/storefront/design/cart/index.html";

/** Renders every project on the fake, whose preview of `path` is `preview`. */
function previewing(path: string, preview: ArtifactPreview, fields: Partial<FakeData> = {}) {
  const data: FakeData = { ...testData, previews: { [path]: preview }, ...fields };
  const api = createFakeApi(data);
  renderApp(data, "zh", api);
  return api;
}

it("renders Markdown documents with formatting and local footnotes without loading linked resources", async () => {
  const text = [
    "# 排查过程",
    "",
    "**记录**[^1] [外部文档](https://example.test/docs) ![示意图](https://example.test/note.png) <!-- 文档行内注释 -->",
    "",
    "<!-- 文档多行注释",
    "第二行 -->",
    "",
    "`<!-- 代码示例 -->`",
    "",
    "<h3>原始 HTML</h3>",
    "",
    '<div title="<!-- 属性原文 -->">保留内容 <!-- 隐藏块内注释 --></div>',
    "",
    '<script>\nconst marker = "<!--";\n</script>',
    "",
    "行内 <textarea>内容<!-- 行内原文 --></textarea> 示例。",
    "",
    "<div>",
    "<!-- 未闭合的块内注释",
    "",
    "按 <kbd>Ctrl</kbd> 继续。",
    "",
    "这里提到 <script> 标签。",
    "",
    "<!-- 独立文档注释 -->",
    "",
    "[^1]: 会话记录",
  ].join("\n");
  previewing(DOCUMENT, { kind: "text", text, truncated: false });

  await openProject("storefront");
  fireEvent.click(await screen.findByRole("button", { name: /^Safari 白屏排查记录/ }));
  const preview = within(await screen.findByRole("region", { name: "资料预览" }));
  await preview.findByRole("heading", { name: "排查过程" });
  expect(preview.getByText("记录").tagName).toBe("STRONG");
  expect(preview.getByRole("link", { name: "1" }).getAttribute("href")).toBe(
    `#${preview.getByText("会话记录").closest("li")?.id}`,
  );
  expect(preview.getByText("外部文档").closest("a")).toBeNull();
  expect(preview.getByText(/示意图/)).toBeTruthy();
  expect(preview.queryByRole("img", { name: "示意图" })).toBeNull();
  expect(preview.queryByRole("heading", { name: "原始 HTML" })).toBeNull();
  expect(preview.queryByText(/文档行内注释|文档多行注释|隐藏块内注释/u)).toBeNull();
  expect(preview.getByText("<!-- 代码示例 -->").tagName).toBe("CODE");
  expect(preview.getByText(/title="<!-- 属性原文 -->"/u)).toBeTruthy();
  expect(preview.getByText(/const marker = "<!--";\s*<\/script>/u)).toBeTruthy();
  expect(preview.getByText(/<textarea>内容<!-- 行内原文 --><\/textarea>/u)).toBeTruthy();
  expect(preview.getByText(/<kbd>Ctrl<\/kbd>/u)).toBeTruthy();
  expect(preview.queryByText(/未闭合的块内注释|独立文档注释/u)).toBeNull();
});

it("opens the same file from the preview toolbar and its table note", async () => {
  const path = "/Users/dev/work/billing/exports/invoices-by-month.csv";
  const rows = ["month,total", ...Array.from({ length: 21 }, (_, index) => `2025-${index + 1},120`)];
  const api = previewing(
    path,
    { kind: "text", text: rows.join("\n"), truncated: false },
    {
      artifacts: testData.artifacts?.map((entry) =>
        entry.path === path ? { ...entry, missing: false } : entry,
      ),
    },
  );

  await openProject("billing");
  fireEvent.click(await screen.findByRole("button", { name: /^invoices-by-month\.csv/ }));
  const preview = within(await screen.findByRole("region", { name: "资料预览" }));
  await preview.findByRole("table");
  const [toolbarOpen, noteOpen] = preview.getAllByRole("button", { name: "用默认应用打开" });
  expect(toolbarOpen?.textContent).toBe("");
  expect(noteOpen?.textContent).toBe("用默认应用打开");
  expect(preview.getAllByRole("row")).toHaveLength(20);
  expect(preview.getByTitle(path).textContent).toBe("exports/invoices-by-month.csv");

  fireEvent.click(toolbarOpen!);
  await waitFor(() => {
    expect(api.callsOf("openArtifact")).toEqual([[path]]);
    expect((noteOpen as HTMLButtonElement).disabled).toBe(false);
  });
  fireEvent.click(noteOpen!);
  fireEvent.click(preview.getByRole("button", { name: "文件详情" }));
  fireEvent.click(preview.getByRole("button", { name: "在 Finder 中显示" }));
  await waitFor(() => {
    expect(api.callsOf("openArtifact")).toEqual([[path], [path]]);
    expect(api.callsOf("revealArtifact")).toEqual([[path]]);
  });
});

it("says what a static web page left out and shows its source as text", async () => {
  const text = '<img src="https://invalid.example/qa272" onerror="window.qa272Executed=true">';
  previewing(PAGE, { kind: "text", text, truncated: false });

  await openProject("storefront");
  fireEvent.click(await screen.findByRole("button", { name: /^index\.html/ }));
  const preview = within(await screen.findByRole("region", { name: "资料预览" }));
  const note = await preview.findByRole("region", { name: "静态预览说明" });
  expect(note.textContent).toContain("文件已读取");
  expect(within(note).getByText("https://invalid.example/qa272")).toBeTruthy();
  expect(within(note).getByText("onerror")).toBeTruthy();
  expect(document.querySelector("iframe")?.getAttribute("sandbox")).toBe("");
  // The full page is one step away in its own app, below the static one.
  expect(preview.getByText("完整效果请用默认应用查看。", { exact: false })).toBeTruthy();
  expect(preview.getAllByRole("button", { name: "用默认应用打开" })).toHaveLength(2);

  fireEvent.click(preview.getByRole("radio", { name: "源码" }));
  expect(document.querySelector("iframe")).toBeNull();
  expect(preview.queryByRole("region", { name: "静态预览说明" })).toBeNull();
  await preview.findByText(/window\.qa272Executed=true/u);

  fireEvent.click(preview.getByRole("radio", { name: "网页" }));
  expect(document.querySelector("iframe")?.getAttribute("srcdoc")).toBe(text);
});

it("shows a blank web page as a note instead of an empty frame", async () => {
  previewing(PAGE, { kind: "text", text: "<!doctype html><title>空</title>", truncated: false });

  await openProject("storefront");
  fireEvent.click(await screen.findByRole("button", { name: /^index\.html/ }));
  const preview = within(await screen.findByRole("region", { name: "资料预览" }));
  expect((await preview.findByRole("region", { name: "静态预览说明" })).textContent).toContain(
    "没有可显示的内容",
  );
  expect(document.querySelector("iframe")).toBeNull();
});

it.each(['<script src="./app.js"></script><div id="root"></div>', '<script src="./app.js"></script>'])(
  "keeps omitted script explanations for an empty application: %s",
  async (text) => {
    previewing(PAGE, { kind: "text", text, truncated: false });
    await openProject("storefront");
    fireEvent.click(await screen.findByRole("button", { name: /^index\.html/ }));
    const preview = within(await screen.findByRole("region", { name: "资料预览" }));
    const note = await preview.findByRole("region", { name: "静态预览说明" });
    expect(note.textContent).toContain("./app.js");
    expect(note.textContent?.includes("没有可显示的内容")).toBe(!text.includes("<div"));
    expect(note.textContent?.includes("源码")).toBe(!text.includes("<div"));
  },
);

it("renders converted documents safely and keeps truncated text readable", async () => {
  previewing(DOCUMENT, {
    kind: "document",
    text: "# 中文文档\n\n[危险链接](javascript:alert(1)) [外部链接](https://example.test) ![图片](https://example.test/private.png)\n\n<script>alert(1)</script>\n\n|项目|内容|\n|---|---|\n|中文|可读|",
    truncated: true,
  });
  await openProject("storefront");
  fireEvent.click(await screen.findByRole("button", { name: /^Safari 白屏排查记录/ }));
  const region = await screen.findByRole("region", { name: "资料预览" });
  const pane = within(region);
  await pane.findByRole("heading", { name: "中文文档" });
  expect(pane.getByText("危险链接").closest("a")).toBeNull();
  expect(pane.getByText("外部链接").closest("a")).toBeNull();
  expect(region.querySelector("img, script, iframe")).toBeNull();
  expect(pane.getByRole("cell", { name: "可读" })).toBeTruthy();
  expect(pane.getByText(/文件太长，这里只显示开头/)).toBeTruthy();
});

it("shows actual file facts and retries a failed document before opening the same path", async () => {
  const previewArtifact = vi
    .fn<(path: string) => Promise<ArtifactPreview>>()
    .mockResolvedValueOnce({
      kind: "document_unavailable",
      reason: "busy",
      size_bytes: 12345,
      modified_at: null,
    })
    .mockResolvedValue({ kind: "document", text: "# 恢复后的文档", truncated: false });
  const api = createFakeApi(testData, { previewArtifact });
  renderApp(testData, "zh", api);
  await openProject("storefront");
  fireEvent.click(await screen.findByRole("button", { name: /^Safari 白屏排查记录/ }));
  const pane = within(await screen.findByRole("region", { name: "资料预览" }));
  await pane.findByText("12,345 字节");
  expect(pane.getByText("无法获取")).toBeTruthy();
  const path = DOCUMENT;
  fireEvent.click(pane.getAllByRole("button", { name: "用默认应用打开" }).at(-1)!);
  await waitFor(() => expect(api.callsOf("openArtifact")).toEqual([[path]]));
  fireEvent.click(pane.getByRole("button", { name: "重试预览" }));
  await pane.findByRole("heading", { name: "恢复后的文档" });
  expect(previewArtifact.mock.calls).toEqual([[path], [path]]);
});

it("uses the toolbar title once without losing the next heading or the path", async () => {
  previewing(DOCUMENT, {
    kind: "text",
    text: "# Safari 白屏排查记录\n\n## 复现步骤\n\n正文。",
    truncated: false,
  });
  await openProject("storefront");
  fireEvent.click(await screen.findByRole("button", { name: /^Safari 白屏排查记录/ }));
  const preview = within(await screen.findByRole("region", { name: "资料预览" }));
  await preview.findByRole("heading", { name: "复现步骤" });
  expect(preview.getAllByRole("heading", { name: "Safari 白屏排查记录" })).toHaveLength(1);
  fireEvent.click(preview.getByRole("button", { name: "文件详情" }));
  expect(preview.getByTitle(DOCUMENT)).toBeTruthy();
});
