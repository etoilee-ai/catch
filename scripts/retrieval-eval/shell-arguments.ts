import { posix } from "node:path";
import type { Word, WordPart } from "sh-syntax/sync";
import { expands } from "./shell-files.ts";
import type { Positionals } from "./shell-functions.ts";

// A fixed basename or assignment prefix is only useful if the word stays
// together. Quoted positional lists and arrays can still yield several fields.
function canSplit(parts: WordPart[], literal: (parts: WordPart[]) => string | null): boolean {
  return parts.some((part) => {
    if (part.type === "Lit" || part.type === "SglQuoted") return false;
    if (part.type !== "DblQuoted") return true;
    return part.parts.some((p) => {
      if (p.type !== "ParamExp") return false;
      if (p.param?.value === "@") return true;
      if (!p.index) return false;
      return p.index.type !== "Word" || !/^\d+$/.test(literal(p.index.parts) ?? "");
    });
  });
}

type Field = { literal: string | null; value: string | null; text: string; glob: boolean; split: boolean };

// Brace expansion precedes character classes in matchesGlob. A NUL cannot
// occur in a pathname, so use it to protect a quoted opening brace.
export function matchesPath(path: string, glob: string) {
  return posix.matchesGlob(glob.includes("\0") ? path.replaceAll("{", "\0") : path, glob);
}

const escape = (c: string) => (c === "{" ? "\0" : "[" + c + "]");
export const literalPattern = (s: string) => s.replace(/[?*[\](){]/g, escape);

// matchesGlob needs literal metacharacters escaped even when another part
// of the same word contains a wildcard.
export function pattern(parts: WordPart[], decode: (parts: WordPart[]) => string | null) {
  const full = decode(parts);

  const segments = parts.map((part) =>
    part.type === "Lit"
      ? part.value.replace(/\\(.)/gs, (_, c) => ("*?[](){".includes(c) ? escape(c) : c === "\n" ? "" : c))
      : decode([part])?.replace(/[?*[\](){]/g, escape),
  );
  if (segments.includes(undefined)) return full;
  const joined = segments.join("");
  const first = parts[0];
  if (first?.type === "Lit" && first.value.startsWith("~/")) {
    const home = decode([{ ...first, value: "~/" }]);
    return home === null ? null : literalPattern(home) + joined.slice(2);
  }
  return joined;
}

export function commandFields(
  words: Word[],
  parameters: (parts: WordPart[]) => Positionals | null | false,
  literal: (parts: WordPart[], quoted?: boolean, expansion?: string | null) => string | null,
  decode: (parts: WordPart[]) => string | null,
) {
  const fields: Field[] = [];
  for (const { parts } of words) {
    const values = parameters(parts);
    if (values === false) return null;
    if (values) {
      // Repeated "$@" through nested calls can otherwise grow exponentially.
      if (values.length + fields.length > 4096) return null;
      for (const value of values)
        fields.push({
          literal: value ?? null,
          value: value ?? null,
          text: value ?? "$",
          glob: false,
          split: value === undefined,
        });
    } else {
      const raw = literal(parts);
      const glob = expands(parts);
      fields.push({
        literal: raw,
        value: glob ? pattern(parts, decode) : decode(parts),
        text: raw ?? literal(parts, false, "$") ?? "$",
        glob,
        split: canSplit(parts, literal),
      });
    }
  }
  return fields;
}

export function positionals(fields: Field[]): Positionals {
  const args: Positionals = [];
  for (const field of fields) {
    if (field.glob || field.split) return [...args, undefined];
    args.push(field.value);
  }
  return args;
}

// Only the first unquoted token of a word can expand a tilde. A tilde in
// the value of a parameter is an ordinary pathname character.
export function homeWord(parts: WordPart[], path: string | null, work: string, changed: Set<string>) {
  const first = parts[0];
  if (
    !path ||
    first?.type !== "Lit" ||
    !(first.value.startsWith("~/") || (first.value === "~" && parts.length === 1))
  )
    return path;
  return changed.has("HOME") ? null : posix.join(work, "../home") + path.slice(1);
}
