import { defineConfig } from "astro/config";

export default defineConfig({
  site: "https://etoilee-ai.github.io",
  base: "/catch/",
  output: "static",
  trailingSlash: "always",
  vite: { build: { assetsInlineLimit: 0 } },
});
