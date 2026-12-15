import { registerCustomCSSVariableTheme } from "@pierre/diffs";

export const syntaxTheme = "catch-syntax";

registerCustomCSSVariableTheme(syntaxTheme, {
  foreground: "var(--color-text)",
  background: "var(--color-bg)",
  "token-keyword": "var(--color-syntax-keyword)",
  "token-string": "var(--color-syntax-string)",
  "token-string-expression": "var(--color-syntax-string)",
  "token-constant": "var(--color-syntax-constant)",
  "token-comment": "var(--color-syntax-comment)",
  "token-function": "var(--color-syntax-function)",
  "token-parameter": "var(--color-syntax-parameter)",
  "token-punctuation": "var(--color-syntax-punctuation)",
  "token-link": "var(--color-syntax-link)",
  "token-inserted": "var(--color-diff-added)",
  "token-deleted": "var(--color-danger)",
  "token-changed": "var(--color-syntax-keyword)",
});
