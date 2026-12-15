/** One allowlist for runtime language selection and the build's lazy grammar catalog. */
export const syntaxLanguages = [
  "typescript",
  "tsx",
  "javascript",
  "json",
  "rust",
  "python",
  "shellscript",
  "markdown",
  "css",
  "html",
  "yaml",
  "toml",
  "diff",
] as const;
export type SyntaxLanguage = (typeof syntaxLanguages)[number];

const aliases: Record<string, SyntaxLanguage> = {
  ts: "typescript",
  tsx: "tsx",
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  mts: "typescript",
  cts: "typescript",
  rs: "rust",
  py: "python",
  sh: "shellscript",
  bash: "shellscript",
  zsh: "shellscript",
  shell: "shellscript",
  md: "markdown",
  htm: "html",
  yml: "yaml",
  patch: "diff",
};

export function syntaxLanguage(label: string): SyntaxLanguage | "text" {
  const name = label.toLowerCase();
  if (Object.hasOwn(aliases, name)) return aliases[name]!;
  return syntaxLanguages.find((language) => language === name) ?? "text";
}

export function fileSyntaxLanguage(path: string): SyntaxLanguage | "text" {
  const name = path.split(/[/\\]/u).at(-1)?.toLowerCase() ?? "";
  if ([".bashrc", ".zshrc", ".bash_profile", ".profile"].includes(name)) return "shellscript";
  const extension = name.lastIndexOf(".");
  return extension < 0 ? "text" : syntaxLanguage(name.slice(extension + 1));
}

export const syntaxMaxLineLength = 2000;

/** Bound synchronous grammar work before loading a language, including single huge lines. */
export function canHighlight(text: string): boolean {
  if (text.length > 100_000) return false;
  let lines = 1;
  let width = 0;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (char === "\r" || char === "\n") {
      if (char === "\r" && text[index + 1] === "\n") index++;
      if (++lines > 2000) return false;
      width = 0;
    } else if (++width > syntaxMaxLineLength) return false;
  }
  return true;
}
