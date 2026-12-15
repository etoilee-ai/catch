import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { api as defaultApi } from "#api-impl";

import { ApiProvider, shouldRetryQuery } from "./api";
import { App } from "./app/App";
import { createUiHealth, observeRendererFailures, UiHealthContext } from "./app/ui-health";
import { LocaleProvider } from "./lib/LocaleProvider";

// Data stays on screen while it reloads; a failed reload keeps the last good data.
const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: shouldRetryQuery, refetchOnWindowFocus: false } },
});

window.catchTheme.connectWindowTheme(defaultApi.setWindowTheme);

const root = document.getElementById("root");
if (root === null) throw new Error("index.html has no #root element");
const health = createUiHealth(defaultApi, root);
observeRendererFailures(health.renderFailed);
createRoot(root, {
  onCaughtError: () => health.renderFailed(),
  onUncaughtError: () => health.renderFailed(),
}).render(
  <StrictMode>
    <LocaleProvider systemLanguage={navigator.language}>
      <ApiProvider api={defaultApi}>
        <QueryClientProvider client={queryClient}>
          <UiHealthContext value={health}>
            <App />
          </UiHealthContext>
        </QueryClientProvider>
      </ApiProvider>
    </LocaleProvider>
  </StrictMode>,
);
