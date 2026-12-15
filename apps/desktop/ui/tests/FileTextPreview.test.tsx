import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ApiProvider } from "../src/api";
import { createFakeApi } from "./support/fakeApi";
import { LocaleProvider } from "../src/lib/LocaleProvider";
import { FileTextPreview } from "../src/widgets/FileTextPreview";
import { testData } from "./fixture";
import { expectTechnicalDetails, sentenceText } from "./support/technicalDetails";

vi.mock("../src/shared/PierreFile", () => ({ default: () => <div>Mounted window only</div> }));
afterEach(cleanup);

it("copies all raw preview text across virtual windows, reports failure and allows retry", async () => {
  const text = "汉👩‍💻é🙂\r\n".repeat(50_000);
  const copyText = vi
    .fn<(text: string) => Promise<void>>()
    .mockRejectedValueOnce(new Error("clipboard unavailable"))
    .mockResolvedValue(undefined);
  render(
    <LocaleProvider systemLanguage="zh">
      <QueryClientProvider client={new QueryClient()}>
        <ApiProvider api={{ ...createFakeApi(testData), copyText }}>
          <FileTextPreview path="notes.txt" text={text} />
        </ApiProvider>
      </QueryClientProvider>
    </LocaleProvider>,
  );
  const button = screen.getByRole("button", { name: "复制预览内容" });
  fireEvent.click(button);
  expect(sentenceText(await screen.findByRole("alert"))).toBe("这次操作未能完成。请重试。");
  expectTechnicalDetails("clipboard unavailable");
  fireEvent.click(button);
  await screen.findByText("已复制预览内容");
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  expect(screen.queryByText("clipboard unavailable")).toBeNull();
  expect(copyText.mock.calls).toEqual([[text], [text]]);
});
