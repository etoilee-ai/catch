import { cleanup, fireEvent, screen, within, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { testData } from "./fixture";
import { renderApp } from "./renderApp";
import { createFakeApi } from "./support/fakeApi";

afterEach(cleanup);

it.each(["zh", "en"] as const)(
  "names opening diagnostics separately from copying them in %s",
  async (locale) => {
    const english = locale === "en";
    const view = english ? "View diagnostics" : "查看诊断信息";
    const copy = english ? "Copy diagnostics" : "复制诊断信息";
    const copyText = vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined);
    const data = { ...testData, diagnostics: "reviewed diagnostic text" };
    renderApp(data, locale, createFakeApi(data, { copyText }));
    fireEvent.click(screen.getByRole("button", { name: english ? "Settings" : "设置" }));
    fireEvent.click(screen.getByRole("button", { name: english ? "Sources and projects" : "来源与项目" }));
    fireEvent.click(
      await screen.findByRole("button", { name: english ? /record can't be read/ : /个记录读不了/ }),
    );
    const unreadable = screen.getByRole("region", { name: /^Codex ·/ });
    const opener = within(unreadable).getByRole("button", { name: view });
    expect(screen.queryByRole("button", { name: copy })).toBeNull();
    fireEvent.click(opener);
    const region = await screen.findByRole("region", {
      name: english ? "Diagnostics" : "诊断信息",
    });
    const clipboard = await within(region).findByRole("button", { name: copy });
    expect(screen.getAllByRole("button", { name: copy })).toHaveLength(1);
    expect(within(unreadable).getByRole("button", { name: view })).toBe(opener);
    expect(copyText).not.toHaveBeenCalled();
    fireEvent.click(clipboard);
    await waitFor(() => expect(copyText).toHaveBeenCalledWith(data.diagnostics));
  },
);
