/// <reference types="vitest/config" />
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { fileURLToPath } from "node:url";

import react from "@vitejs/plugin-react";
import { defineConfig, normalizePath, type Plugin } from "vite";

import { engineProxy } from "./engine-proxy.ts";
import { plainDiffCatalogs } from "./scripts/plain-diff-catalogs.ts";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
// Vite reports module ids with forward slashes on every platform.
const API_DIR = normalizePath(here("./src/api/"));
const ENGINE_API = `${API_DIR}engine.ts`;
/** catch-dev-server, which answers the engine preview's reads (ADR-0013). */
const ENGINE_SERVER = `http://127.0.0.1:${process.env.CATCH_ENGINE_PORT ?? "4180"}`;
/** Browser transports and test data must never ship in the desktop bundle. */
const isPreviewModule = (id: string) =>
  id.startsWith(API_DIR) && /^(engine|engine-events|preview-native)\.ts$/.test(id.slice(API_DIR.length));

function tauriContentSecurityPolicy(): string {
  const config = JSON.parse(readFileSync(here("../src-tauri/tauri.conf.json"), "utf8")) as {
    app?: { security?: { csp?: unknown } };
  };
  const csp = config.app?.security?.csp;
  if (typeof csp !== "string" || !csp.trim()) {
    throw new Error("The engine preview needs the packaged app's CSP from tauri.conf.json");
  }
  return csp;
}

/** A blocking, same-origin script sets the theme before the page can paint, under Tauri's CSP. */
function themeScript(): Plugin {
  const path = here("./src/lib/theme.ts");
  const script = () => stripTypeScriptTypes(readFileSync(path, "utf8"));
  return {
    name: "catch:theme-script",
    configureServer(server) {
      server.middlewares.use("/theme.js", (_req, res) => {
        res.setHeader("Content-Type", "text/javascript");
        res.end(script());
      });
    },
    buildStart() {
      if (this.environment.config.command === "build") {
        this.addWatchFile(path);
        this.emitFile({ type: "asset", fileName: "theme.js", source: script() });
      }
    },
  };
}

/** A release build must never contain a browser transport or its stand-ins: Catch shows no sample data. */
function refusePreviewModules(): Plugin {
  return {
    name: "catch:refuse-preview-modules",
    apply: "build",
    generateBundle() {
      const previews = [...this.getModuleIds()]
        .filter(isPreviewModule)
        .map((id) => `src/api/${id.slice(API_DIR.length)}`);
      if (previews.length > 0) {
        this.error(`Development modules (${previews.join(", ")}) are in a release build`);
      }
    },
  };
}

export default defineConfig(({ mode, isPreview }) => {
  // The engine preview reads from catch-dev-server; native calls have fixed stand-ins.
  const engine = mode === "engine";
  // Tests render on the fake API they pass in (tests/support); the app itself talks to Tauri.
  const api = engine ? ENGINE_API : here("./src/api/tauri.ts");
  const proxy = engine ? { "/__engine": engineProxy(ENGINE_SERVER) } : undefined;
  // The packaged app's CSP; the engine preview may also fetch from its own origin, the proxy.
  const csp = () => {
    const policy = tauriContentSecurityPolicy();
    if (!engine) return policy;
    const directive = /(^|;\s*)connect-src(?=\s|;|$)/u;
    if (!directive.test(policy)) throw new Error("The engine preview needs a connect-src CSP directive");
    return policy.replace(directive, "$1connect-src 'self'");
  };
  return {
    plugins: [
      react(),
      themeScript(),
      plainDiffCatalogs(),
      ...(engine || mode === "test" ? [] : [refusePreviewModules()]),
    ],
    resolve: { alias: { "#api-impl": api } },
    build: { outDir: engine ? "dist-engine" : "dist" },
    server: { port: 5173, strictPort: true, proxy },
    // Previews start under the packaged app's restrictions.
    preview: {
      port: engine ? 4174 : 4173,
      strictPort: true,
      proxy,
      headers: isPreview && engine ? { "Content-Security-Policy": csp() } : undefined,
    },
    clearScreen: false,
    test: { environment: "jsdom", include: ["tests/**/*.test.{ts,tsx}"] },
  };
});
