import { QueryClient } from "@tanstack/react-query";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { Api, ChatDetail, ChatEntry } from "../src/api";
import { chatKeys } from "../src/queries/chat";
import { recentImages } from "../src/features/projects/conversation/recentImages";
import { MessageImage } from "../src/features/projects/conversation/MessageImage";
import { testData } from "./fixture";
import { createFakeApi } from "./support/fakeApi";
import { renderWithProviders } from "./support/renderWithProviders";

afterEach(cleanup);

const entry: ChatEntry = {
  id: "image",
  kind: "image",
  title: "截图",
  text: "",
  status: "completed",
  detail_bytes: 128,
  unavailable_bytes: 0,
  paths: [],
  at: null,
};

function show(view: ChatDetail["view"]) {
  renderWithProviders(
    <MessageImage
      entry={entry}
      loadDetail={async () => ({ raw: "diagnostic bytes are not the image source", view, copy: "raw copy" })}
      files={{ agent: "codex", sessionId: "image-view", runtimeId: null }}
    />,
    { api: createFakeApi(testData) },
  );
}

it("uses the core's image data instead of interpreting raw diagnostic text", async () => {
  show({ kind: "image", mime_type: "image/png", data: "aGVsbG8=" });
  const thumbnail = await screen.findByRole("button", { name: "查看原图：截图" });
  expect(thumbnail.querySelector("img")?.getAttribute("src")).toBe("data:image/png;base64,aGVsbG8=");
});

it.each([
  ["invalid", "图片格式不受支持或内容已损坏"],
  ["too_large", "图片太大，无法预览"],
] as const)("renders the core's %s image failure", async (reason, message) => {
  show({ kind: "invalid_image", reason });
  expect(await screen.findByText(message)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "查看原图：截图" })).toBeNull();
});

it("returning to a history image reuses it; a new source record or a live image reads again", async () => {
  const sourced = { ...entry, id: "source/1/1/0/128/0/abc/image" };
  const view = { kind: "image", mime_type: "image/png", data: "aGVsbG8=" } as const;
  const loadDetail = vi.fn<(id: string) => Promise<ChatDetail>>(async () => ({
    raw: "",
    view,
    copy: "raw copy",
  }));
  const client = new QueryClient();
  const mount = (image: ChatEntry, runtimeId: string | null) => {
    renderWithProviders(
      <MessageImage
        entry={image}
        loadDetail={loadDetail}
        files={{ agent: "codex", sessionId: "image-revisit", runtimeId }}
      />,
      { api: thumbnails(loadDetail), client },
    );
    return screen.findByRole("button", { name: "查看原图：截图" });
  };
  for (const [image, runtimeId, reads] of [
    [sourced, null, 1],
    [sourced, null, 1],
    [{ ...sourced, id: "source/1/2/0/128/0/def/image" }, null, 2],
    [sourced, "live", 3],
  ] as const) {
    await mount(image, runtimeId);
    expect(loadDetail).toHaveBeenCalledTimes(reads);
    cleanup();
  }
});

it("aborts the image delivery when its last mounted consumer leaves", async () => {
  const client = new QueryClient();
  const cached = { ...entry, id: "source/1/1/0/128/0/abc/image" };
  const files = { agent: "codex", sessionId: "image-cancel", runtimeId: null };
  recentImages(client).set(JSON.stringify(chatKeys.image(files, cached)), "data:image/png;base64,aGVsbG8=");
  const paints = vi
    .spyOn(recentImages(client), "afterPaint")
    .mockImplementation(
      (signal) =>
        new Promise((resolve) => signal?.addEventListener("abort", () => resolve(), { once: true })),
    );
  const loadDetail = () => new Promise<ChatDetail>(() => {});
  const mount = () =>
    renderWithProviders(<MessageImage entry={cached} loadDetail={loadDetail} files={files} />, {
      api: createFakeApi(testData),
      client,
    });
  const first = mount();
  const second = mount();
  await vi.waitFor(() => expect(paints).toHaveBeenCalledTimes(1));
  const signal = paints.mock.calls[0]![0]!;
  first.unmount();
  expect(signal.aborted).toBe(false);
  second.unmount();
  expect(signal.aborted).toBe(true);
  client.clear();
});

it.each(["source/1/1/0/128/0/abc/image", "live-image"])(
  "reuses an unfinished detail read when %s remounts",
  async (id) => {
    const client = new QueryClient();
    let finish!: (detail: ChatDetail) => void;
    const loadDetail = vi.fn<() => Promise<ChatDetail>>(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const mount = () =>
      renderWithProviders(
        <MessageImage
          entry={{ ...entry, id }}
          loadDetail={loadDetail}
          files={{
            agent: "codex",
            sessionId: "image-pending",
            runtimeId: id === "live-image" ? "live" : null,
          }}
        />,
        { api: thumbnails(loadDetail), client },
      );
    mount().unmount();
    await new Promise((resolve) => setTimeout(resolve, 10));
    mount();
    expect(loadDetail).toHaveBeenCalledTimes(1);
    finish({ raw: "", copy: "", view: { kind: "image", mime_type: "image/png", data: "aGVsbG8=" } });
    expect(await screen.findByRole("button", { name: "查看原图：截图" })).toBeTruthy();
    cleanup();
    client.clear();
  },
);

/** A source record's thumbnail comes from the API; route it to the test's detail reader. */
function thumbnails(loadDetail: (id: string) => Promise<ChatDetail>) {
  return createFakeApi(testData, { chatHistoryImage: (_agent, _session, id) => loadDetail(id) });
}

it("a source image shows its thumbnail and reads the original only when the viewer opens", async () => {
  const sourced = { ...entry, id: "source/1/1/0/128/0/abc/image" };
  const image = (data: string) =>
    ({ raw: "", copy: "", view: { kind: "image", mime_type: "image/png", data } }) as const;
  const preview = vi.fn<Api["chatHistoryImage"]>(async () => image("dGh1bWI="));
  const api = createFakeApi(testData, { chatHistoryImage: preview });
  const loadDetail = vi.fn<(id: string) => Promise<ChatDetail>>(async () => image("b3JpZ2luYWw="));
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  const client = new QueryClient();
  renderWithProviders(
    <MessageImage
      entry={sourced}
      loadDetail={loadDetail}
      files={{ agent: "codex", sessionId: "s", runtimeId: null }}
    />,
    { api, client },
  );
  const thumbnail = await screen.findByRole("button", { name: "查看原图：截图" });
  expect(thumbnail.querySelector("img")?.getAttribute("src")).toBe("data:image/png;base64,dGh1bWI=");
  expect(preview.mock.calls).toEqual([["codex", "s", sourced.id, undefined]]);
  expect(loadDetail).not.toHaveBeenCalled();
  fireEvent.click(thumbnail);
  const viewer = screen.getByRole("img", { hidden: true, name: "截图" });
  await vi.waitFor(() => expect(viewer.getAttribute("src")).toBe("data:image/png;base64,b3JpZ2luYWw="));
  expect(loadDetail.mock.calls).toEqual([[sourced.id]]);
  fireEvent(screen.getByRole("dialog"), new Event("close"));
  expect(screen.queryByRole("img", { hidden: true, name: "截图" })).toBeNull();
  await vi.waitFor(() =>
    expect(
      client.getQueryData(
        chatKeys.imageOriginal({ agent: "codex", sessionId: "s", runtimeId: null }, sourced),
      ),
    ).toBeUndefined(),
  );
  fireEvent.click(thumbnail);
  await vi.waitFor(() => expect(loadDetail).toHaveBeenCalledTimes(2));
});

it("keeps accepted originals accessible when thumbnail decoding exceeds its budget", async () => {
  const sourced = { ...entry, id: "source/1/1/0/128/0/abc/image" };
  const api = createFakeApi(testData, {
    chatHistoryImage: async () => ({
      raw: "",
      copy: "",
      view: { kind: "invalid_image", reason: "too_large" },
    }),
  });
  const loadDetail = vi.fn<() => Promise<ChatDetail>>(async () => ({
    raw: "",
    copy: "",
    view: { kind: "image", mime_type: "image/png", data: "b3JpZ2luYWw=" },
  }));
  renderWithProviders(
    <MessageImage
      entry={sourced}
      loadDetail={loadDetail}
      files={{ agent: "codex", sessionId: "s", runtimeId: null }}
    />,
    { api },
  );
  const open = await screen.findByRole("button", { name: "查看原图：截图" });
  expect(loadDetail).not.toHaveBeenCalled();
  fireEvent.click(open);
  await vi.waitFor(() =>
    expect(screen.getByRole("img", { name: "截图" }).getAttribute("src")).toBe(
      "data:image/png;base64,b3JpZ2luYWw=",
    ),
  );
});

it.each(["rejected", "invalid", "too_large"])(
  "shows an original read failure (%s) and retries explicitly",
  async (failure) => {
    const sourced = { ...entry, id: "source/1/1/0/128/0/abc/image" };
    const api = createFakeApi(testData, {
      chatHistoryImage: async () => ({
        raw: "",
        copy: "",
        view: { kind: "image", mime_type: "image/png", data: "dGh1bWI=" },
      }),
    });
    const loadDetail = vi
      .fn<() => Promise<ChatDetail>>()
      .mockImplementationOnce(async () => {
        if (failure === "rejected") throw new Error("private diagnostic");
        return {
          raw: "",
          copy: "",
          view: { kind: "invalid_image", reason: failure as "invalid" | "too_large" },
        };
      })
      .mockResolvedValue({
        raw: "",
        copy: "",
        view: { kind: "image", mime_type: "image/png", data: "b3JpZ2luYWw=" },
      });
    renderWithProviders(
      <MessageImage
        entry={sourced}
        loadDetail={loadDetail}
        files={{ agent: "codex", sessionId: "s", runtimeId: "live" }}
      />,
      { api },
    );
    fireEvent.click(await screen.findByRole("button", { name: "查看原图：截图" }));
    const retry = await screen.findByRole("button", { name: "重新读取" });
    expect(screen.getByRole("img", { name: "截图" }).getAttribute("src")).toBe(
      "data:image/png;base64,dGh1bWI=",
    );
    fireEvent.click(retry);
    await vi.waitFor(() =>
      expect(screen.getByRole("img", { name: "截图" }).getAttribute("src")).toBe(
        "data:image/png;base64,b3JpZ2luYWw=",
      ),
    );
  },
);

it("can reread a live image when the browser cannot decode it", async () => {
  const loadDetail = vi.fn<() => Promise<ChatDetail>>(async () => ({
    raw: "",
    copy: "",
    view: { kind: "image", mime_type: "image/png", data: "aGVsbG8=" },
  }));
  renderWithProviders(
    <MessageImage
      entry={entry}
      loadDetail={loadDetail}
      files={{ agent: "codex", sessionId: "live", runtimeId: "live" }}
    />,
    { api: createFakeApi(testData) },
  );
  fireEvent.click(await screen.findByRole("button", { name: "查看原图：截图" }));
  fireEvent.error(screen.getByRole("img", { name: "截图" }));
  fireEvent.click(await screen.findByRole("button", { name: "重新读取" }));
  await vi.waitFor(() => expect(loadDetail).toHaveBeenCalledTimes(2));
  expect(screen.getByText("图片格式不受支持或内容已损坏")).toBeTruthy();
});
