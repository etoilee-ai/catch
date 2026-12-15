import { matchesPath } from "./shell-arguments.ts";
import { posix } from "node:path";
import { operands as readerOperands, readerArguments } from "./shell-files.ts";
import type { Documents } from "./desktop.ts";

type Source = {
  dir: string | null;
  command: string;
  args: (string | null)[];
  globs?: boolean[];
  outputMode?: unknown;
};

function numbered(source: Pick<Source, "command" | "args">) {
  const { flags } = readerArguments(source.command, source.args);
  const modes = flags
    .map((x) => x.flag)
    .filter((flag) => ["-n", "--line-number", "-N", "--no-line-number"].includes(flag));
  return ["-n", "--line-number"].includes(modes.at(-1) ?? "");
}

const search = new Set(["rg", "grep", "egrep", "fgrep"]);
function targets({ dir, command, args, globs }: Source) {
  if (!dir || !search.has(command)) return [];
  const { positions, flags } = readerArguments(command, args);
  const listing = command === "rg" && flags.some((f) => f.flag === "--files");
  const files = listing ? positions : readerOperands(command, args).files;
  // A partial operand list cannot rule out a returned filename.
  if (files.some((i) => !args[i] || args[i] === "-")) return [];
  return files.map((i) => ({ path: posix.resolve(dir, args[i]!.normalize("NFC")), glob: globs?.[i] }));
}

function selectedBy(full: string, target: { path: string; glob?: boolean }) {
  if (!target.glob) return target.path === "/" || full === target.path || full.startsWith(target.path + "/");
  // The shell can expand a pattern to a directory as well as to a file.
  for (let path = full; path !== "/"; path = posix.dirname(path))
    if (matchesPath(path, target.path)) return true;
  return false;
}

function format(source: Source, library: string, documents: Documents) {
  const { command, args } = source;
  if (["Glob", "ls", "find", "fd"].includes(command)) return "listing";
  if (command === "Grep")
    return source.outputMode === "content" ? "context" : source.outputMode === "count" ? "match" : "listing";
  if (!search.has(command)) return "unknown";
  const { flags } = readerArguments(command, args);
  const listing = new Set([
    "-l",
    "--files",
    "--files-with-matches",
    "--files-without-match",
    "--files-without-matches",
  ]);
  if (command !== "rg") listing.add("-L");
  const nul = flags.some(({ flag }) => flag === "--null" || flag === (command === "rg" ? "-0" : "-Z"));
  if (flags.some(({ flag }) => listing.has(flag))) return nul ? "nulList" : "listing";
  if (
    flags.some(
      ({ flag }) =>
        flag === "--no-filename" ||
        (command !== "rg" && flag === "-h") ||
        (command === "rg" && flag === "-I"),
    )
  )
    return "text";
  if (flags.some(({ flag }) => flag === "--json")) return "json";
  const selected = targets(source);
  const single =
    selected.length === 1 &&
    (selected[0].glob
      ? [...documents.keys()].filter((file) => matchesPath(posix.join(library, file), selected[0].path))
          .length === 1
      : documents.has(posix.relative(library, selected[0].path)));
  if (single && !flags.some(({ flag }) => flag === "-H" || flag === "--with-filename")) return "text";
  if (nul) return "nul";
  if (
    command === "rg" &&
    flags.filter(({ flag }) => flag === "--heading" || flag === "--no-heading").at(-1)?.flag === "--heading"
  ) {
    if (numbered({ command, args })) return "heading";
    // Without numbers, a single-file search can emit only the matching text.
    if (flags.some(({ flag }) => /context|^-[ABC0-9]$/.test(flag))) return "text";
    if (
      flags.some(({ flag }) =>
        ["-o", "--only-matching", "--pre", "--max-columns", "-M", "--trim"].includes(flag),
      )
    )
      return "firstHeading";
    const replacement = flags.filter(({ flag }) => flag === "-r" || flag === "--replace").at(-1);
    // Pass-through and multiline matches can emit untouched blank lines.
    if (flags.some(({ flag }) => ["--passthru", "--passthrough", "-U", "--multiline"].includes(flag)))
      return replacement ? "firstHeading" : "plainHeading";
    // A nonempty literal replacement cannot generate a blank match line.
    if (replacement)
      return replacement.value && !/[$\r\n]/.test(replacement.value) ? "literalHeading" : "firstHeading";
    // A nonempty literal pattern cannot select an empty line. Never execute
    // an arbitrary regular expression from the recorded command.
    const pattern = args[readerArguments(command, args).positions[0]];
    const simple = flags.every(({ flag }) =>
      [
        "--heading",
        "--no-heading",
        "-H",
        "-N",
        "-F",
        "--fixed-strings",
        "-i",
        "-s",
        "-g",
        "--glob",
        "--hidden",
        "--no-line-number",
      ].includes(flag),
    );
    if (
      simple &&
      pattern &&
      (/^[\p{L}\p{N} _-]+$/u.test(pattern) ||
        (!/[\r\n]/.test(pattern) && flags.some(({ flag }) => flag === "-F" || flag === "--fixed-strings")))
    )
      return "literalHeading";
    return "plainHeading";
  }
  if (flags.some(({ flag }) => /^(?:--(?:before-context|after-context|context)|-[ABC0-9])$/.test(flag)))
    return "context";
  return "match";
}

// Verify ambiguous line numbers only for options known to retain the whole line.
function intact({ command, args }: Source) {
  return (
    ["rg", "grep", "fgrep", "egrep"].includes(command) &&
    readerArguments(command, args).flags.every(({ flag }) =>
      /^(-[nHABCiFswegtT]|--(heading|hidden|glob|iglob|type|type-not|include|exclude|exclude-dir|no-ignore|line-number|with-filename|no-heading|before-context|context|after-context|ignore-case|fixed-strings|regexp))$/.test(
        flag,
      ),
    )
  );
}
function records(output: string, mode: string) {
  if (mode === "nulList") return output.split("\0");
  const lines = output.split(/\r?\n/);
  if (mode === "firstHeading") return lines.slice(0, 1);
  if (mode === "batchHeading") return lines.slice(0, -1).filter((line) => line.endsWith(".md"));
  if (mode === "literalHeading")
    return lines.filter((line, i) => line && (i === 0 || (i >= 3 && !lines[i - 1] && lines[i - 2])));
  if (mode === "heading" || mode === "plainHeading")
    return lines.filter(
      (line, i) =>
        line &&
        (i === 0 || !lines[i - 1]) &&
        (mode === "heading" ? /^\d+[:-]/.test(lines[i + 1] ?? "") : i + 1 < lines.length),
    );
  if (mode === "nul")
    return lines.filter((line) => line.includes("\0")).map((line) => line.split("\0", 1)[0]);
  return output.split(/[\r\n\0]/);
}

function candidates(record: string, mode: string) {
  if (
    [
      "batchHeading",
      "heading",
      "plainHeading",
      "literalHeading",
      "firstHeading",
      "nul",
      "nulList",
      "listing",
    ].includes(mode)
  )
    return [record];
  // rg JSON paths are separate from the matching line, which can itself mention other files.
  if (mode === "json" && record.startsWith("{")) {
    try {
      const path = JSON.parse(record)?.data?.path;
      if (typeof path?.text === "string") return [path.text as string];
      if (typeof path?.bytes === "string") return [Buffer.from(path.bytes, "base64").toString("utf8")];
      return [];
    } catch {
      // A plain directory name can also start with a brace.
    }
  }
  if (mode === "json") return [];

  const names = Array.from(record.matchAll(/\.md(?=:|-\d+-)/g), (m) => record.slice(0, m.index! + 3));
  if (mode === "context") return names;
  if (mode === "match") return /\.md:/.test(record) ? [record.split(/(?<=\.md):/, 1)[0]] : [];
  return [...names, record];
}

export function resultPaths(
  output: string,
  work: string,
  sources: Source[],
  native: boolean,
  documents: Documents,
) {
  const returned = new Set<string>();
  const library = posix.join(work, "library");
  const modes = new Set(sources.map((s) => format(s, library, documents)));
  // Unnumbered headings share a framing convention. A mixed stream
  // needs the parser that allows for blank matches.
  if (modes.has("plainHeading")) modes.delete("literalHeading");
  const selections = sources.map(targets);
  const restricted = selections.every((set) => set.length > 0) ? selections.flat() : [];
  let previous: string[] | undefined;
  // A bare line from another program can look exactly like a filename. Keep
  // combined streams only when all producers use the same record format.
  if (!native && (modes.size !== 1 || modes.has("unknown") || modes.has("text"))) return returned;
  let mode = [...modes][0] ?? "unknown";
  if (sources.length > 1 && (mode === "literalHeading" || mode === "plainHeading") && sources.every(intact))
    mode = "batchHeading";
  const roots = new Set(
    sources.map(({ dir, command, args }) => {
      if (!dir || command !== "ls") return dir;
      const operands = readerArguments("ls", args).positions.map((i) => args[i]);
      if (!operands.length || operands.every((arg) => arg?.endsWith(".md"))) return dir;
      return operands.length === 1 && operands[0] ? posix.resolve(dir, operands[0]) : null;
    }),
  );
  const canVerify = sources.length > 0 && sources.every((s) => numbered(s) && intact(s));
  for (const record of records(output, mode)) {
    // Separate rg processes need not print a blank separator. An intact
    // match from the preceding file is still ambiguous at this boundary.
    if (mode === "batchHeading" && previous?.includes(record)) continue;
    // An unnumbered match can itself spell a heading after a blank source line.
    if (mode === "plainHeading" && previous) {
      // A search can omit any number of source lines between two matches.
      const blank = previous.indexOf("");
      if (blank >= 0 && previous.includes(record, blank + 1)) continue;
    }
    const matches = new Set<string>();
    const verified = new Set<string>();
    for (const raw of candidates(record, mode)) {
      const path = raw.normalize("NFC");

      function consider(root: string) {
        const key = posix.relative(library, posix.resolve(root, path));
        const row = documents.get(key);
        if (restricted.length) {
          const full = posix.join(library, key);
          if (!restricted.some((p) => selectedBy(full, p))) return;
        }
        if (!row) return;
        const name = "library/" + key;
        matches.add(name);
        const hit = /^([:-])(\d+)\1(.*)$/.exec(record.slice(raw.length));
        if (canVerify && hit && row.lines[Number(hit[2]) - 1] === hit[3]) verified.add(name);
      }
      if (posix.isAbsolute(path)) consider(work);
      else {
        // Never borrow a working directory from an unrelated command in the same trace.
        const searches = sources.every((s) =>
          ["rg", "grep", "fgrep", "egrep", "ls", "find", "fd"].includes(s.command),
        );
        if (roots.size === 1 || (searches && !roots.has(null)))
          for (const root of roots) if (root) consider(root);
        if ((native || roots.has(work)) && /^(?:\.\/)?library\//.test(path)) consider(work);
        if (!matches.size && roots.size === 1 && roots.has(work) && !path.startsWith("../"))
          consider(library);
      }
    }
    const identified = matches.size > 1 ? verified : matches;
    if (identified.size === 1) {
      const path = [...identified][0];
      returned.add(path);
      previous = documents.get(path.slice("library/".length))?.lines;
    }
  }
  return returned;
}
