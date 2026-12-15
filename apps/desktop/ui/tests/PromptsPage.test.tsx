import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Api, MyPrompts, Prompt } from "../src/api";
import { promptCopyText } from "../src/features/prompts/copyText";
import { dayLabel, sentAt } from "../src/features/prompts/when";
import { testData } from "./fixture";
import { rail, renderApp } from "./renderApp";
import { afterWrite } from "./support/engine-answers";
import { createFakeApi, type FakeData } from "./support/fakeApi";
import { expectTechnicalDetails, sentenceText } from "./support/technicalDetails";

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.useRealTimers();
});

const STOREFRONT = "/Users/dev/work/storefront";
const BILLING = "/Users/dev/work/billing";
const MINUTE = 60_000;
const now = Date.now();
const CODE =
  '给适配器加几份样本：\n```json\n{"type":"session_meta"}\n{"type":"response_item"}\n```\n然后跑一遍测试。';
const APPROVAL = "好，按你的建议做，PR获得approve后就合并掉，全部做完后再通知我";

describe("prompt copy text", () => {
  it.each(["*", "**", "_", "__"])("removes a single outer %s around plain text", (marker) => {
    expect(promptCopyText(`${marker}${APPROVAL}${marker}`)).toBe(APPROVAL);
    expect(promptCopyText(`${marker}Keep  these spaces.${marker}`)).toBe("Keep  these spaces.");
  });

  it.each([
    CODE,
    "**第一行\n第二行**",
    "**# 输出格式**",
    "**1. 第一步**",
    "**保留 [链接](https://example.com)**",
    "**检查 https://example.com**",
    "**运行 `cargo test`**",
    "**保留 {{name}}**",
    "**保留 <input> 示例**",
    "**逐字输出 \\`ok\\`**",
    "***保留嵌套强调***",
    "**只强调部分**，保留其他字符",
    "**首尾标记不匹配*",
  ])("copies %j exactly when its syntax matters", (source) => {
    expect(promptCopyText(source)).toBe(source);
  });
});

function said(session: string, text: string, minutesAgo: number, sentence: string, common = false): Prompt {
  const of = testData.sessions.find((candidate) => candidate.session_id === session)!;
  return {
    agent: of.agent,
    session_id: session,
    record_id: `${session}/${minutesAgo}`,
    project_id: of.project_id,
    text,
    at: now - minutesAgo * MINUTE,
    sentence,
    common,
  };
}

const repeatedTests = {
  kind: "repeated" as const,
  sentence: "tests",
  text: "跑一下测试，失败的话先告诉我原因再改",
  count: 4,
  variants: ["跑一下测试，失败的话先告诉我原因再**修改**"],
  last_at: now - 5 * MINUTE,
  project_ids: [STOREFRONT, BILLING],
};

const myPrompts: MyPrompts = {
  prompts: [
    said("s1", "跑一下测试，失败的话先告诉我原因再改", 5, "tests", true),
    said("s2", CODE, 50, "samples"),
    said("s3", "把发票导出改成按月分组", 180, "invoices"),
  ],
  common: [repeatedTests],
};

/** Opens 我的提示词 from the rail. */
async function openPrompts(
  data: FakeData = { ...testData, myPrompts, clipboard: [] },
  api: Api = createFakeApi(data),
) {
  renderApp(data, "zh", api);
  fireEvent.click(within(rail()).getByRole("button", { name: "我的提示词" }));
  await screen.findByRole("heading", { name: "我的提示词" });
  return data;
}

describe("我的提示词", () => {
  it("switches tabs with arrows and keeps only the selected tab in the Tab order", async () => {
    await openPrompts();
    const all = screen.getByRole("tab", { name: /^全部/ });
    all.focus();
    fireEvent.keyDown(all, { key: "ArrowLeft" });
    const common = screen.getByRole("tab", { name: /^常用/, selected: true });
    expect(document.activeElement).toBe(common);
    expect(all.tabIndex).toBe(-1);
    expect(common.tabIndex).toBe(0);
    expect(screen.getByText("4 次")).toBeTruthy();
    fireEvent.keyDown(common, { key: "End" });
    expect(document.activeElement).toBe(all);
    expect(all.getAttribute("aria-selected")).toBe("true");
  });

  it("identifies the prompt being saved and clears its pending state after a failure", async () => {
    const data = { ...testData, myPrompts, clipboard: [] };
    const api = createFakeApi(data);
    let reject!: (reason: unknown) => void;
    vi.spyOn(api, "setPromptCommon").mockImplementation(
      () =>
        new Promise<void>((_resolve, fail) => {
          reject = fail;
        }),
    );
    await openPrompts(data, api);
    const row = screen.getByText("把发票导出改成按月分组").closest("li")!;
    const pin = within(row).getByRole("button", { name: "标记为常用" });
    fireEvent.click(pin);
    await waitFor(() => expect(pin.getAttribute("aria-busy")).toBe("true"));
    expect(within(row).getByRole("status").textContent).toBe("保存中…");
    expect(screen.getAllByText("保存中…")).toHaveLength(1);
    expect(
      screen
        .getAllByRole("button", { name: /标记为常用|移出常用/ })
        .every((button) => (button as HTMLButtonElement).disabled),
    ).toBe(true);
    await act(async () =>
      reject({ kind: "store", reason: { code: "system", detail: "database is locked" }, retryable: true }),
    );
    await waitFor(() => expect(pin.getAttribute("aria-busy")).not.toBe("true"));
    expect(screen.queryByText("保存中…")).toBeNull();
    expect(pin).toHaveProperty("disabled", false);
    expect(screen.getByRole("alert").textContent).toContain(
      "Catch 读写自己的数据时出错。请重试；如果一直出错，请重新打开 Catch。",
    );
  });

  it("lists every prompt verbatim with where it was sent, folding code until expanded", async () => {
    await openPrompts();
    expect(screen.getByText("共 3 条，来自 2 个项目")).toBeTruthy();
    const all = screen.getByRole("tab", { name: /^全部\s*3$/ });
    expect(all.getAttribute("aria-selected")).toBe("true");
    expect(screen.getAllByRole("tab")[0]).toBe(screen.getByRole("tab", { name: /^常用\s*1$/ }));
    expect(screen.getByText(`storefront · Claude Code · ${sentAt(now - 5 * MINUTE, "zh")}`)).toBeTruthy();
    // A code block stays out of the way until the user asks for the whole prompt.
    expect(screen.getByText("‹代码 2 行›")).toBeTruthy();
    expect(screen.queryByText(/"type":"session_meta"/u)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: `展开 · ${Array.from(CODE).length} 字` }));
    expect(screen.getByText(/"type":"session_meta"/u).closest("pre")).toBeTruthy();
  });

  it("renders prompt Markdown, opens web links, and copies the original text", async () => {
    const url = "https://example.com/pull/50";
    const text = [
      `请**检查** [${url}](${url}) 和 \`cargo test\`，然后看[检查记录](https://example.com/checks)`,
      "",
      "## 验证步骤",
      "",
      "- 复测安装",
      "",
      "> 保留原始记录",
      "",
      "[本机文件](file:///tmp/checklist) ![截图](https://example.com/image.png)",
      "",
      "<details><summary>原始 HTML</summary></details>",
    ].join("\n");
    const data = {
      ...testData,
      clipboard: [],
      myPrompts: { prompts: [said("s1", text, 5, "markdown")], common: [] },
    };
    const browser = vi.spyOn(window, "open").mockReturnValue(null);
    const api = createFakeApi(data);
    const openLink = vi.spyOn(api, "openExternalUrl");
    try {
      await openPrompts(data, api);
      const link = screen.getByRole("link", { name: url });
      expect(screen.getAllByText(url, { exact: true })).toHaveLength(1);
      expect(link.getAttribute("href")).toBe(url);
      expect(screen.getByText("检查").tagName).toBe("STRONG");
      expect(screen.getByText("cargo test").tagName).toBe("CODE");
      expect(fireEvent.contextMenu(link)).toBe(true);
      expect(screen.queryByRole("menu")).toBeNull();
      fireEvent.click(link);
      expect(browser).toHaveBeenCalledWith(url, "_blank", "noopener,noreferrer");

      const expand = screen.getByRole("button", { name: /^展开/u });
      openLink.mockRejectedValueOnce(new Error("浏览器不可用"));
      fireEvent.click(link);
      const problem = await screen.findByRole("alert");
      expect(sentenceText(problem)).toBe("没能打开链接。请重试。");
      expect(problem.closest(".prompt-text")).toBeNull();
      expect(expand.getAttribute("aria-expanded")).toBe("false");
      fireEvent.click(link);
      expect(screen.queryByRole("alert")).toBeNull();

      let rejectEarlier!: (error: Error) => void;
      openLink.mockReturnValueOnce(
        new Promise<void>((_, reject) => {
          rejectEarlier = reject;
        }),
      );
      fireEvent.click(link);
      fireEvent.click(screen.getByRole("link", { name: "检查记录" }));
      await act(async () => rejectEarlier(new Error("较早的链接打开失败")));
      expect(screen.queryByRole("alert")).toBeNull();

      fireEvent.click(expand);
      expect(screen.getByRole("heading", { name: "验证步骤" })).toBeTruthy();
      expect(screen.getByText("复测安装").closest("ul")).toBeTruthy();
      expect(screen.getByText("保留原始记录").closest("blockquote")).toBeTruthy();
      expect(screen.queryByRole("link", { name: "本机文件" })).toBeNull();
      expect(screen.getByText("本机文件")).toBeTruthy();
      expect(screen.queryByRole("img", { name: "截图" })).toBeNull();
      expect(screen.queryByText("原始 HTML")).toBeNull();

      fireEvent.click(screen.getByRole("button", { name: "复制提示词" }));
      await waitFor(() => expect(screen.getByRole("status").textContent).toBe("已复制"));
      expect(data.clipboard).toEqual([text]);
    } finally {
      browser.mockRestore();
    }
  });

  it("filters by project and by words, counting what is left and clearing both", async () => {
    await openPrompts();
    fireEvent.click(screen.getByRole("button", { name: "所有项目" }));
    fireEvent.click(await screen.findByRole("menuitemradio", { name: /billing/ }));
    expect(screen.getByText("1 条")).toBeTruthy();
    expect(screen.getByText("把发票导出改成按月分组")).toBeTruthy();
    expect(screen.queryByText("跑一下测试，失败的话先告诉我原因再改")).toBeNull();
    fireEvent.change(screen.getByRole("searchbox", { name: "搜索提示词" }), {
      target: { value: "签名证书" },
    });
    expect(screen.getByText("没有说过“签名证书”")).toBeTruthy();
    expect(screen.getByText("搜的是你发给 Agent 的原话，换个词试试")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "清除筛选" }));
    expect(screen.getAllByRole("listitem").filter((item) => item.className === "prompt")).toHaveLength(3);
  });

  it("shows repeated sentences with their count, other wordings and projects in 常用", async () => {
    await openPrompts();
    fireEvent.click(screen.getByRole("tab", { name: /^常用\s*1$/ }));
    const badge = screen.getByText("4 次");
    expect(badge.getAttribute("title")).toBe("发过 4 次");
    expect(
      screen.getByText(`最近一次 ${sentAt(now - 5 * MINUTE, "zh", true)} · storefront、billing`),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "还有 1 种说法" }));
    const variant = screen.getByText("修改");
    expect(variant.tagName).toBe("STRONG");
    expect(fireEvent.contextMenu(variant)).toBe(true);
    expect(screen.queryByRole("menu")).toBeNull();
    // Words found only in another wording still find the sentence.
    fireEvent.change(screen.getByRole("searchbox", { name: "搜索提示词" }), { target: { value: "修改" } });
    expect(screen.getByText("4 次")).toBeTruthy();
  });

  it("marks a prompt as common and takes a repeated one out, saying so each time", async () => {
    const data: FakeData = { ...testData, myPrompts, clipboard: [] };
    const [testing, samples, monthly] = myPrompts.prompts;
    // What the engine lists after each write: the marked prompt joins 常用, then the repeated
    // sentence leaves it.
    const marked = { ...monthly!, common: true };
    const answers: MyPrompts[] = [
      { prompts: [testing!, samples!, marked], common: [repeatedTests, { kind: "marked", prompt: marked }] },
      {
        prompts: [{ ...testing!, common: false }, samples!, marked],
        common: [{ kind: "marked", prompt: marked }],
      },
    ];
    const api = afterWrite(createFakeApi(data), "setPromptCommon", () => {
      data.myPrompts = answers.shift();
    });
    await openPrompts(data, api);
    const invoices = screen.getByText("把发票导出改成按月分组").closest("li")!;
    fireEvent.click(within(invoices).getByRole("button", { name: "标记为常用" }));
    expect(await screen.findByText("已标记为常用")).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: /^常用\s*2$/ }));
    expect(screen.getByText("手动标记").closest(".prompt-meta")).toBeTruthy();

    const tests = screen.getByText("4 次").closest("li")!;
    fireEvent.click(within(tests).getByRole("button", { name: "移出常用" }));
    expect(await screen.findByText("已移出常用")).toBeTruthy();
    await waitFor(() => expect(screen.queryByText("4 次")).toBeNull());
    expect(screen.getByRole("tab", { name: /^常用\s*1$/ })).toBeTruthy();
    expect(api.callsOf("setPromptCommon")).toEqual([
      ["invoices", true],
      ["tests", false],
    ]);
  });

  it("copies a clean sentence from both tabs and offers the original in its context menu", async () => {
    const text = `**${APPROVAL}**`;
    const prompt = said("s1", text, 5, "approval", true);
    const data = await openPrompts({
      ...testData,
      myPrompts: { prompts: [prompt], common: [{ kind: "marked", prompt }] },
      clipboard: [],
    });

    fireEvent.click(screen.getByRole("button", { name: "复制提示词" }));
    await waitFor(() => expect(data.clipboard).toEqual([APPROVAL]));

    fireEvent.click(screen.getByRole("tab", { name: /^常用/ }));
    const row = screen.getByText(APPROVAL).closest("li")!;
    const copy = within(row).getByRole("button", { name: "复制提示词" });
    fireEvent.click(copy);
    await waitFor(() => expect(data.clipboard).toEqual([APPROVAL, APPROVAL]));
    expect(within(row).getByText("已复制")).toBeTruthy();

    const textNode = within(row).getByText(APPROVAL);
    const selection = window.getSelection()!;
    selection.selectAllChildren(textNode);
    expect(fireEvent.contextMenu(textNode)).toBe(true);
    expect(screen.queryByRole("menu")).toBeNull();
    selection.removeAllRanges();

    fireEvent.contextMenu(row, { clientX: 100, clientY: 100 });
    const original = screen.getByRole("menuitem", { name: "复制原文" });
    expect(document.activeElement).toBe(original);
    fireEvent.click(original);
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("已复制原文"));
    expect(data.clipboard).toEqual([APPROVAL, APPROVAL, text]);
    expect(document.activeElement).toBe(copy);
  });

  it("says why when it cannot copy", async () => {
    await openPrompts({ ...testData, myPrompts, copyFailure: { kind: "failed", message: "剪贴板不可用" } });
    fireEvent.click(screen.getAllByRole("button", { name: "复制提示词" })[0]!);
    expect(sentenceText(await screen.findByRole("alert"))).toBe("没能复制。请重试。");
  });

  it("remembers the selected tab across visits, empty results and a temporarily empty 常用", async () => {
    const onlyStorefront = { ...myPrompts, common: [{ ...repeatedTests, project_ids: [STOREFRONT] }] };
    await openPrompts({ ...testData, myPrompts: onlyStorefront });
    fireEvent.click(screen.getByRole("tab", { name: /^常用\s*1$/ }));
    fireEvent.click(screen.getByRole("button", { name: "所有项目" }));
    fireEvent.click(await screen.findByRole("menuitemradio", { name: /billing/ }));
    expect(screen.getByText("这个项目里还没有常用的话")).toBeTruthy();
    fireEvent.change(screen.getByRole("searchbox", { name: "搜索提示词" }), {
      target: { value: "签名证书" },
    });
    expect(screen.getByRole("tab", { name: /^常用/, selected: true })).toBeTruthy();
    expect(screen.getByText("没有说过“签名证书”")).toBeTruthy();

    cleanup();
    await openPrompts({ ...testData, myPrompts: { prompts: myPrompts.prompts.slice(1), common: [] } });
    expect(screen.getByRole("tab", { name: /^全部/, selected: true })).toBeTruthy();
    expect(screen.queryByRole("tab", { name: /^常用/ })).toBeNull();
    expect(screen.getByText("把发票导出改成按月分组")).toBeTruthy();

    cleanup();
    await openPrompts();
    expect(screen.getByRole("tab", { name: /^常用/, selected: true })).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: /^全部/ }));

    cleanup();
    await openPrompts();
    expect(screen.getByRole("tab", { name: /^全部/, selected: true })).toBeTruthy();
  });

  it("says why it cannot read", async () => {
    const failing = { ...testData, myPrompts };
    renderApp(
      failing,
      "zh",
      createFakeApi(failing, {
        myPrompts: () => Promise.reject({ kind: "failed", message: "磁盘读不了" }),
      }),
    );
    fireEvent.click(within(rail()).getByRole("button", { name: "我的提示词" }));
    expect(await screen.findByText("读不到提示词")).toBeTruthy();
    expect(screen.getByText("这次操作未能完成。请重试。")).toBeTruthy();
    expectTechnicalDetails("磁盘读不了");
  });

  it("names days the way the design labels them", () => {
    const tuesday = new Date(2026, 10, 17, 16, 38);
    const at = (days: number, hour: number) => new Date(2026, 10, 17 - days, hour, 0).getTime();
    expect(dayLabel(at(0, 9), "zh", tuesday)).toBe("今天");
    expect(dayLabel(at(1, 9), "zh", tuesday)).toBe("昨天");
    expect(dayLabel(at(2, 9), "zh", tuesday)).toBe("周日");
    expect(dayLabel(at(14, 9), "zh", tuesday)).toBe("11 月 3 日");
    expect(sentAt(at(1, 19), "zh", false, tuesday)).toBe("昨天 19:00");
    expect(sentAt(at(0, 9), "zh", true, tuesday)).toBe("今天 9:00");
  });
});

it("shows matches in folded code and other wordings without replacing the copied prompt", async () => {
  const data = await openPrompts();
  const search = screen.getByRole("searchbox", { name: "搜索提示词" });
  fireEvent.change(search, { target: { value: "SESSION_META" } });
  expect(screen.getByText("session_meta").tagName).toBe("MARK");
  fireEvent.click(screen.getByRole("button", { name: "复制提示词" }));
  await waitFor(() => expect(data.clipboard).toEqual([CODE]));
  fireEvent.change(search, { target: { value: "修改" } });
  fireEvent.click(screen.getByRole("tab", { name: /^常用/ }));
  expect(screen.getByText("其他说法")).toBeTruthy();
  expect(screen.getByText("修改").tagName).toBe("MARK");
  fireEvent.click(screen.getByRole("button", { name: "复制提示词" }));
  await waitFor(() => expect(data.clipboard).toEqual([CODE, repeatedTests.variants[0]]));
});

it("reveals the replacement hit while keeping the expanded prompt and keyboard focus", async () => {
  await openPrompts();
  const search = screen.getByRole("searchbox", { name: "搜索提示词" });
  fireEvent.change(search, { target: { value: "session_meta" } });
  fireEvent.click(screen.getByRole("button", { name: /^展开/u }));
  const mark = screen.getByText("session_meta");
  const reveal = vi.fn<HTMLElement["scrollIntoView"]>();
  mark.scrollIntoView = reveal;
  search.focus();
  fireEvent.change(search, { target: { value: "response_item" } });
  expect(screen.getByText("response_item")).toBe(mark);
  expect(reveal).toHaveBeenCalledWith({ block: "nearest" });
  expect(document.activeElement).toBe(search);
});
