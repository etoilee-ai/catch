import { QueryClient } from "@tanstack/react-query";
import { fireEvent, screen, within } from "@testing-library/react";

import type { Api, Changes } from "../src/api";
import { App } from "../src/app/App";
import type { Locale } from "../src/lib/i18n";
import { createFakeApi, type FakeData } from "./support/fakeApi";
import { renderWithProviders } from "./support/renderWithProviders";

const systemTheme = { preference: "system", saveError: null, windowError: null } as const;

/**
 * Renders the whole app on `api`, in Chinese unless a test asks for another language; without one
 * the app runs on the fake API over `data` (support/README.md). The app opens on the home
 * page; most tests start from every project, so that is shown unless a test asks for `"home"`.
 */
export function renderApp(
  data: FakeData,
  locale: Locale = "zh",
  api: Api = createFakeApi(data),
  start: "projects" | "home" | "startup" = "projects",
) {
  // The browser loads the theme script in <head> before mounting React.
  window.catchTheme ??= {
    getSnapshot: () => systemTheme,
    subscribe: () => () => {},
    setPreference: () => {},
    connectWindowTheme: () => {},
  };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  if (start !== "startup" && data.firstRunDone !== false) client.setQueryData(["first-run"], true);
  renderWithProviders(<App />, { api, locale, client });
  if (start === "projects") {
    const pages = screen.getByRole("navigation", { name: locale === "zh" ? "页面" : "Pages" });
    fireEvent.click(
      within(pages).getByRole("button", { name: locale === "zh" ? "全部项目" : "All projects" }),
    );
  }
}

/**
 * `api`, whose own announcements still reach the app, with more in the test's hands: `announce`
 * tells the app what changed, as the shell does after a write that `api` itself does not make.
 */
export function announcing(api: Api) {
  const listeners = new Set<(changes: Changes) => void>();
  const none: Changes = { sync: false, data: false, edits: false, chats: false, watch: false, bodies: false };
  return {
    api: {
      ...api,
      onDataChanged: async (listener: (changes: Changes) => void) => {
        listeners.add(listener);
        const stop = await api.onDataChanged(listener);
        return () => {
          listeners.delete(listener);
          stop();
        };
      },
    },
    announce: (changes: Partial<Changes>) => {
      for (const listener of listeners) listener({ ...none, ...changes });
    },
  };
}

/** The rail, where pages and projects are chosen. */
export function rail() {
  return screen.getByRole("navigation", { name: "页面" });
}

/** Shows one project from the rail, once the rail has read the projects. */
export async function openProject(name: string | RegExp) {
  const projects = await within(rail()).findByRole("list", { name: "项目" });
  fireEvent.click(await within(projects).findByRole("button", { name }));
}

/** Opens settings from the gear at the foot of the rail. */
export function openSettings() {
  fireEvent.click(screen.getByRole("button", { name: "设置" }));
}

export function openLibrarySettings() {
  openSettings();
  fireEvent.click(screen.getByRole("button", { name: "会话复用" }));
}

export function openSourceSettings() {
  openSettings();
  fireEvent.click(screen.getByRole("button", { name: "来源与项目" }));
}

/** Settings' 项目 card, opening settings from the rail unless it shows. */
export async function settingsProjects() {
  if (screen.queryByRole("button", { name: "设置" }) !== null) openSourceSettings();
  return screen.findByRole("list", { name: "项目" });
}

/** The row of the project at `path` in settings' 项目 card; two projects can share a name. */
export async function settingsProjectRow(path: string): Promise<HTMLElement> {
  const card = await settingsProjects();
  const found = (await within(card).findByText(path, { exact: false })).closest("li");
  if (found === null) throw new Error(`${path} is in a row`);
  return found;
}

/** Chooses `item` from the ··· menu of the project at `path` in settings. */
export async function chooseForProject(path: string, item: string) {
  const row = await settingsProjectRow(path);
  fireEvent.click(within(row).getByRole("button", { name: /的更多操作$/ }));
  fireEvent.click(within(row).getByRole("menuitem", { name: item }));
  return row;
}

/** Leaves settings the way its rail offers, back to the page it was opened from. */
export function leaveSettings() {
  fireEvent.click(screen.getByRole("button", { name: "返回" }));
}
