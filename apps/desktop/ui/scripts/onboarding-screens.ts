import type { Shot } from "./screen-capture.ts";
import { emptyStore, failBusy } from "./screen-prepare.ts";

/** The design sample, read by the real engine, in a store the user has not entered (`first-run`). */
export const server = "design";

export const shots: Shot[] = [
  {
    file: "first-run.png",
    light: true,
    start: "first-run",
    act: (page) => page.getByRole("heading", { name: /^找到了你的/ }).waitFor(),
  },
  {
    file: "extra-first-run-nothing-yet.png",
    start: "first-run",
    // The engine answers that the first read has found nothing yet.
    prepare: (design) => design.control({ method: "listProjects", error: { kind: "no_data_yet" } }),
    // The app retries a failed read before it shows why, so this view comes after a while.
    act: (page) => page.getByRole("heading", { name: "正在找你的对话" }).waitFor({ timeout: 20_000 }),
  },
  {
    file: "extra-first-run-empty.png",
    start: "first-run",
    // A finished read that found nothing.
    prepare: emptyStore,
    act: (page) => page.getByRole("heading", { name: "还没有找到对话" }).waitFor(),
  },
  {
    file: "extra-first-run-permission.png",
    start: "first-run",
    // The system refuses to read Codex's sessions, as the first-run flow on the engine does.
    faults: { unreadable: [".codex/sessions"] },
    act: (page) =>
      page
        .getByText(/^无读取权限/)
        .first()
        .waitFor(),
  },
  {
    file: "extra-first-run-starting.png",
    // Whether the user entered Catch before is still being read.
    prepare: (design) => design.control({ method: "firstRunDone", hold: true }),
    // Startup shows no rail yet.
    rail: false,
    act: (page) => page.getByRole("heading", { name: "正在打开 Catch" }).waitFor(),
  },
  {
    file: "extra-first-run-settings-error.png",
    prepare: failBusy("firstRunDone"),
    rail: false,
    act: (page) => page.getByRole("button", { name: "继续进入 Catch" }).waitFor(),
  },
];
