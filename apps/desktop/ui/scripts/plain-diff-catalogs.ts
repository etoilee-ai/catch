import type { Plugin } from "vite";
import { syntaxLanguages } from "../src/lib/syntax.ts";

// Prune optional catalogs at the Pierre import boundary; only selected grammars ship.
const unavailable = `function unavailable() {
  throw new Error("Catch diffs only support the Shiki JavaScript backend");
}`;
const catalogs: Record<string, string> = {
  "shiki/engine/oniguruma": `${unavailable} export { unavailable as createOnigurumaEngine };`,
  "shiki/wasm": `${unavailable} export default unavailable;`,
  "@pierre/highlights": `${unavailable} export {
    unavailable as codeToTokens, unavailable as isSupportedLanguage,
    unavailable as registerLanguages, unavailable as LiveTokenizer
  };`,
  "shiki/langs": "",
  "@pierre/theming/themes": "export const themes = { getTheme() { return undefined; } };",
  "@pierre/highlights/themes/loader": "export const themes = {};",
};
const prefix = "\0catch:plain-diff-catalog:";
const languageCatalog = prefix + "syntax-catalog";

export function plainDiffCatalogs(): Plugin {
  let grammarImporter: string | undefined;
  return {
    name: "catch:plain-diff-catalogs",
    enforce: "pre",
    resolveId(source, importer) {
      if (source in catalogs && importer?.replaceAll("\\", "/").includes("/@pierre/diffs/")) {
        if (source === "shiki/langs") grammarImporter = importer;
        return source === "shiki/langs" ? languageCatalog : prefix + source;
      }
    },
    async load(id) {
      if (id === languageCatalog) {
        const entries = await Promise.all(
          syntaxLanguages.map(async (language) => {
            // Resolve from Pierre's declared Shiki dependency, including strict pnpm layouts.
            const resolved = await this.resolve(`shiki/langs/${language}`, grammarImporter);
            if (!resolved) this.error(`Cannot resolve syntax grammar: ${language}`);
            return `${JSON.stringify(language)}: () => import(${JSON.stringify(resolved.id)})`;
          }),
        );
        return `export const bundledLanguages = {${entries.join(",")}};`;
      }
      if (id.startsWith(prefix)) return catalogs[id.slice(prefix.length)];
    },
    generateBundle(_options, bundle) {
      for (const chunk of Object.values(bundle)) {
        if (
          chunk.type === "chunk" &&
          chunk.isEntry &&
          Object.keys(chunk.modules).some((id) => id.replaceAll("\\", "/").includes("/@shikijs/langs/"))
        )
          this.error("Syntax grammars must load lazily, outside the startup entry");
      }
      const forbidden = [...this.getModuleIds()].find((id) => {
        const path = id.replaceAll("\\", "/");
        if (/\/(?:@shikijs\/(?:themes|engine-oniguruma)|@pierre\/highlights)\//.test(path)) return true;
        if (!path.includes("/@shikijs/langs/")) return false;
        const language = /\/([^/]+)\.mjs$/.exec(path)?.[1];
        return !syntaxLanguages.some((allowed) => allowed === language);
      });
      if (forbidden)
        this.error(`Syntax highlighting must not ship non-whitelisted grammars or backends: ${forbidden}`);
    },
  };
}
