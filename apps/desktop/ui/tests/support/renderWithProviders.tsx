import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import type { ReactNode } from "react";

import { ApiProvider, type Api } from "../../src/api";
import { LocaleProvider } from "../../src/lib/LocaleProvider";
import type { Locale } from "../../src/lib/i18n";

export function renderWithProviders(
  ui: ReactNode,
  { api, locale = "zh", client = new QueryClient() }: { api: Api; locale?: Locale; client?: QueryClient },
) {
  // jsdom has no media queries; responsive flows run in the real-engine browser suites.
  window.matchMedia ??= (media) => ({
    matches: false,
    media,
    onchange: null,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent: () => true,
  });
  return render(ui, {
    wrapper: ({ children }) => (
      <LocaleProvider systemLanguage={locale}>
        <ApiProvider api={api}>
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        </ApiProvider>
      </LocaleProvider>
    ),
  });
}
