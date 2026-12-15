import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { LocaleProvider } from "../src/lib/LocaleProvider";
import { MarkdownContent, type FileReferenceAction } from "../src/shared/MarkdownContent";

afterEach(cleanup);

it("uses typed Markdown nodes and keeps raw code/link targets through sanitization", () => {
  const open = vi.fn<FileReferenceAction>();
  const web = vi.fn<(url: string) => void>();
  const text = [
    "`src/a%20b.ts:3` [文件](file:///w/a%20b.ts#L3) [Unicode](src/界面.ts:3) `codex.mjs:2`",
    "[引用][local]",
    "",
    "[local]: src/other.ts:5",
    "",
    "```txt\nsecret.ts:3\n```",
    "![图片](private.ts:1) 普通路径 plain.ts:3 `Button`",
    '<code data-catch-file-reference="private.ts:1">private.ts:1</code>',
    "[网站](https://example.test) [危险](javascript:alert(1)) [页内](#section)",
  ].join("\n");
  const { container } = render(
    <LocaleProvider systemLanguage="zh">
      <MarkdownContent text={text} onOpenFile={open} onOpenLink={web} />
    </LocaleProvider>,
  );
  const references = screen.getAllByRole("button");
  expect(references.map((button) => button.getAttribute("aria-label"))).toEqual([
    "预览文件：src/a%20b.ts:3",
    "预览文件：file:///w/a%20b.ts#L3",
    "预览文件：src/界面.ts:3",
    "预览文件：codex.mjs:2",
    "预览文件：src/other.ts:5",
  ]);
  for (const button of references) fireEvent.click(button);
  expect(open.mock.calls.map(([reference]) => reference)).toEqual([
    { target: "src/a%20b.ts:3", kind: "inline_code" },
    { target: "file:///w/a%20b.ts#L3", kind: "link" },
    { target: "src/界面.ts:3", kind: "link" },
    { target: "codex.mjs:2", kind: "inline_code" },
    { target: "src/other.ts:5", kind: "link" },
  ]);
  expect(container.querySelector("pre")?.textContent).toBe("secret.ts:3\n");
  expect(container.querySelector('a[href^="file:"]')).toBeNull();
  fireEvent.click(screen.getByRole("link", { name: "网站" }));
  expect(web).toHaveBeenCalledWith("https://example.test/");
});

it("lets the enclosing link own code labels without nested actions", () => {
  const open = vi.fn<FileReferenceAction>();
  const web = vi.fn<(url: string) => void>();
  const { container } = render(
    <LocaleProvider systemLanguage="zh">
      <MarkdownContent
        text="[`file.ts`](src/real.ts:3) [`other.ts`](https://example.test/guide)"
        onOpenFile={open}
        onOpenLink={web}
      />
    </LocaleProvider>,
  );
  const local = screen.getByRole("button", { name: "预览文件：src/real.ts:3" });
  expect(local.querySelector("code")?.textContent).toBe("file.ts");
  expect(container.querySelector("button button, a button")).toBeNull();
  expect(screen.getAllByRole("button")).toEqual([local]);
  fireEvent.click(local);
  fireEvent.click(screen.getByRole("link", { name: "other.ts" }));
  expect(open.mock.calls.map(([reference]) => reference)).toEqual([
    { target: "src/real.ts:3", kind: "link" },
  ]);
  expect(web).toHaveBeenCalledWith("https://example.test/guide");
});

it("keeps unrelated surfaces and repaired streaming syntax non-interactive", () => {
  const open = vi.fn<FileReferenceAction>();
  const page = (streaming: boolean, source: string) => (
    <LocaleProvider systemLanguage="zh">
      <MarkdownContent text={source} streaming={streaming} onOpenFile={open} />
      <MarkdownContent text="`src/readonly.ts:3` [只读](src/readonly.ts:3)" />
    </LocaleProvider>
  );
  const { rerender } = render(page(true, "`src/live.ts:3"));
  expect(screen.queryByRole("button")).toBeNull();
  rerender(page(true, "`src/live.ts:3`"));
  expect(screen.queryByRole("button")).toBeNull();
  rerender(page(false, "`src/live.ts:3`"));
  fireEvent.click(screen.getByRole("button", { name: "预览文件：src/live.ts:3" }));
  expect(open.mock.calls[0]?.[0]).toEqual({ target: "src/live.ts:3", kind: "inline_code" });
  expect(screen.getAllByRole("button")).toHaveLength(1);
});

it("does not share equal source positions between messages or source-preserving prompts", () => {
  const first = vi.fn<FileReferenceAction>();
  const second = vi.fn<FileReferenceAction>();
  render(
    <LocaleProvider systemLanguage="zh">
      <MarkdownContent text="`src/first.ts:3`" onOpenFile={first} />
      <MarkdownContent text="`src/other.ts:3` <!-- 用户原话 -->" preserveSource onOpenFile={second} />
    </LocaleProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "预览文件：src/first.ts:3" }));
  fireEvent.click(screen.getByRole("button", { name: "预览文件：src/other.ts:3" }));
  expect(first.mock.calls[0]?.[0]).toEqual({ target: "src/first.ts:3", kind: "inline_code" });
  expect(second.mock.calls[0]?.[0]).toEqual({ target: "src/other.ts:3", kind: "inline_code" });
  expect(screen.getByText("<!-- 用户原话 -->", { exact: false })).toBeTruthy();
});

it.each(["ftp://example.test:22", "vscode://file/work/source.ts:3", "custom:foo.ts:3"])(
  "keeps the non-local URI %s out of file-preview actions",
  (target) => {
    const open = vi.fn<FileReferenceAction>();
    render(
      <LocaleProvider systemLanguage="zh">
        <MarkdownContent text={`[outside](${target}) \`${target}\``} onOpenFile={open} />
      </LocaleProvider>,
    );
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByText(target)).toBeTruthy();
    expect(open).not.toHaveBeenCalled();
  },
);

it("retains exact short, relative, Windows and native-file targets after the URI guard", () => {
  const targets = [
    "a.b",
    ".env",
    "archive.7z",
    "1.2.3.ts",
    "v1.2-notes.md",
    "1.2.3-linux.tar.gz",
    "1.2.3-release.7z",
    "1.2.3+build.md",
    "1.2.3-beta.1+build.7z",
    "1.2.3-alpha.beta",
    "1.2.3-beta:2",
    "./1.2.3-beta.1+build.7",
    "src/v1.2-notes.md",
    'src/"v1.2-notes".md',
    String.raw`C:\work\1.2.3-linux.tar.gz`,
    "foo:2",
    "foo(bar).ts",
    "src/(group)/page.tsx",
    "src/console.log()",
    "./console.log()",
    "./1.2.3",
    "console.log():2",
    "1.2.3:2",
    "codex.mjs:2",
    "file.ts:2:4",
    "src/real.ts:3",
    String.raw`C:\work\source.ts:3`,
    "file:///w/source.ts#L3",
  ];
  const open = vi.fn<FileReferenceAction>();
  render(
    <LocaleProvider systemLanguage="zh">
      <MarkdownContent text={targets.map((target) => `\`${target}\``).join(" ")} onOpenFile={open} />
    </LocaleProvider>,
  );
  for (const target of targets) fireEvent.click(screen.getByRole("button", { name: `预览文件：${target}` }));
  expect(open.mock.calls.map(([reference]) => reference)).toEqual(
    targets.map((target) => ({ target, kind: "inline_code" })),
  );
});

// Ambiguous filenames remain available through actual Markdown destinations below.
const ambiguousFileTargets = [
  "src/a ;b.ts:3",
  "./src/a ; b.ts:3",
  "../src/a && b.ts:3",
  "/work/src/a | b.ts:3",
  "C:\\work\\a ; b.ts:3",
  "\\\\server\\share\\a | b.ts:3",
  "src/a$(b).ts:3",
];

it.each([
  ...ambiguousFileTargets,
  "cd apps/desktop; pnpm test",
  "./scripts/check.sh | tee log.txt",
  "cargo test 2>/dev/null",
  "cmd >out.txt",
  "echo $(cat src/a.ts)",
  "cd apps/desktop ;pnpm test",
  "cd apps/desktop ; pnpm test",
  "./scripts/check.sh &&pnpm test",
  "./scripts/check.sh&& pnpm test",
  "./scripts/check.sh |tee log.txt",
  "./scripts/check.sh| tee log.txt",
  "/work/check.sh | tee log.txt",
  "C:\\work\\check.cmd | more",
  "\\\\server\\share\\check.cmd | more",
  "cargo test 2> /dev/null",
  "cargo test 2>>/tmp/output.txt",
  "cargo test >/dev/null",
  "cargo test 2>&1",
  "cmd <src/input.txt",
  "cmd> out.txt",
  "echo prefix$(cat src/a.ts)",
  "src/$(cat name.txt).ts:3",
  "echo `cat src/a.ts`",
  "src/a`b`c.ts:3",
  "$HOME/src/view.tsx:3",
  "${HOME}/src/view.tsx:3",
  "sh -c 'printf \"A\\nB\\n\" >&2; exit 7'",
  "[view](src/view.tsx:3)",
  "cd apps/desktop && pnpm test",
  "$HOME",
  "$(pwd)/src/view.tsx:3",
  "cat src/view.tsx | head",
  "test src/view.tsx || exit 1",
  "cat src/view.tsx ; exit 1",
  "src/a ; b.ts:3",
  "cat src/view.tsx > output.txt",
  "`pwd`/src/view.tsx:3",
])("keeps inline-code expressions and quoted Markdown %s out of file-reference actions", (target) => {
  const open = vi.fn<FileReferenceAction>();
  render(
    <LocaleProvider systemLanguage="zh">
      <MarkdownContent text={"`` " + target + " ``"} onOpenFile={open} />
      <MarkdownContent text={"`` " + target + " ``"} preserveSource onOpenFile={open} />
    </LocaleProvider>,
  );
  expect(screen.getAllByText(target)).toHaveLength(2);
  expect(screen.queryByRole("button")).toBeNull();
  expect(open).not.toHaveBeenCalled();
});

it("preserves whole file targets with spaces, quotes, Unicode, Windows and URI locations", () => {
  const targets = [
    "src/a;b.ts:3",
    "src/a|b.ts:3",
    "src/a&&b.ts:3",
    "src/a&b.ts:3",
    "src/a<b>.ts:3",
    "src/a>>b.ts:3",
    "src/a`b.ts:3",
    "src/$HOME.ts:3",
    "./$HOME/view.tsx:3",
    "my directory/a;b.ts:3",
    "src/my view.tsx:3",
    "src/界 面.tsx:3:4",
    'src/O\'Reilly "guide".tsx:3',
    "C:\\Program Files\\界 面\\view.tsx:3:4",
    "\\\\server\\share\\my view.tsx:3",
    "file:///w/my%20view.tsx#L3",
    "file:///w/a%20;%20b.ts#L3",
    "codex.mjs:2",
    "my directory/README",
    "src/Makefile",
    "Dockerfile:3",
    "[report](v1).tsx:3",
  ];
  const open = vi.fn<FileReferenceAction>();
  render(
    <LocaleProvider systemLanguage="zh">
      <MarkdownContent text={targets.map((target) => "`` " + target + " ``").join(" ")} onOpenFile={open} />
    </LocaleProvider>,
  );
  for (const target of targets) fireEvent.click(screen.getByRole("button", { name: `预览文件：${target}` }));
  expect(open.mock.calls.map(([reference]) => reference)).toEqual(
    targets.map((target) => ({ target, kind: "inline_code" })),
  );
});

it("keeps ambiguous filenames literal in actual Markdown destinations", () => {
  const targets = [
    ...ambiguousFileTargets,
    "console.log()",
    "1.2.3",
    "v1.2.3-beta+4",
    "$HOME/src/view.tsx:3",
    "src/a;b.ts:3",
    "src/a ; b.ts:3",
    "src/a`b`c.ts:3",
  ];
  const open = vi.fn<FileReferenceAction>();
  const text = targets
    .map((target, index) => `[literal ${index}](<${target.replaceAll("\\", "\\\\")}>)`)
    .join(" ");
  render(
    <LocaleProvider systemLanguage="zh">
      <MarkdownContent text={text} onOpenFile={open} />
    </LocaleProvider>,
  );
  for (const button of screen.getAllByRole("button")) fireEvent.click(button);
  expect(open.mock.calls.map(([reference]) => reference)).toEqual(
    targets.map((target) => ({ target, kind: "link" })),
  );
});

it("renders the native reply's JSON literal as ordinary code instead of a file action", () => {
  const open = vi.fn<FileReferenceAction>();
  const literal = '{"exit_code":42,"signal":null}';
  const { container } = render(
    <LocaleProvider systemLanguage="zh">
      <MarkdownContent text={`\`${literal}\``} onOpenFile={open} />
    </LocaleProvider>,
  );
  expect(container.querySelector("code")?.textContent).toBe(literal);
  expect(screen.queryByRole("button")).toBeNull();
  expect(open).not.toHaveBeenCalled();
});

it.each([
  '{"file":"src/view.tsx","nested":{"exit_code":42,"signal":null}}',
  '["src/view.tsx",{"line":3}]',
  '{ "message": "界面 🌿", "path": "C:\\\\work\\\\file.ts" }',
  '[{"label":"brace } and quote \\\"", "path":"src/a.ts"}]',
  '  {"file":"src/view.tsx"}  ',
])("keeps complete inline JSON data %s literal on static and source-preserving surfaces", (literal) => {
  const open = vi.fn<FileReferenceAction>();
  const { container } = render(
    <LocaleProvider systemLanguage="zh">
      <MarkdownContent text={"`` " + literal + " ``"} onOpenFile={open} />
      <MarkdownContent text={"`` " + literal + " ``"} preserveSource onOpenFile={open} />
    </LocaleProvider>,
  );
  expect([...container.querySelectorAll("code")].map((node) => node.textContent)).toEqual([literal, literal]);
  expect(screen.queryByRole("button")).toBeNull();
  expect(open).not.toHaveBeenCalled();
});

it("keeps real paths and explicit JSON-looking filenames actionable", () => {
  const literal = '{"exit_code":42,"signal":null}';
  const inline = [
    "src/[slug].tsx:3",
    "src/{x}.ts:3",
    "./" + literal,
    './["src/view.tsx"]',
    '{"line":3}.json',
  ];
  const open = vi.fn<FileReferenceAction>();
  const text = [...inline.map((path) => "`" + path + "`"), `[literal](<${literal}>)`].join(" ");
  render(
    <LocaleProvider systemLanguage="zh">
      <MarkdownContent text={text} onOpenFile={open} />
    </LocaleProvider>,
  );
  for (const button of screen.getAllByRole("button")) fireEvent.click(button);
  expect(open.mock.calls.map(([reference]) => reference)).toEqual([
    ...inline.map((target) => ({ target, kind: "inline_code" })),
    { target: literal, kind: "link" },
  ]);
});

it.each(['{"file":"src/view.tsx"', '["src/view.tsx"', '{file:"src/view.tsx"}', "[src/view.tsx]"])(
  "retains the existing candidate policy for incomplete or invalid JSON: %s",
  (target) => {
    const open = vi.fn<FileReferenceAction>();
    render(
      <LocaleProvider systemLanguage="zh">
        <MarkdownContent text={`\`${target}\``} onOpenFile={open} />
      </LocaleProvider>,
    );
    const button = screen.getByRole("button", { name: `预览文件：${target}` });
    fireEvent.click(button);
    expect(open).toHaveBeenCalledExactlyOnceWith({ target, kind: "inline_code" }, button);
  },
);

it.each([8192, 8193])("bounds JSON inference before parsing %s UTF-16 units", (length) => {
  const target = `{"path":"${"a".repeat(length - 11)}"}`;
  const parse = vi.spyOn(JSON, "parse");
  try {
    expect(target.length).toBe(length);
    render(
      <LocaleProvider systemLanguage="zh">
        <MarkdownContent text={`\`${target}\``} onOpenFile={() => {}} />
        <MarkdownContent text={`\`${target}\``} />
      </LocaleProvider>,
    );
    expect(screen.queryByRole("button")).toBeNull();
    expect(parse.mock.calls.filter(([input]) => input === target)).toHaveLength(length === 8192 ? 1 : 0);
  } finally {
    parse.mockRestore();
  }
});
