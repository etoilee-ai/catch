import { BinCmdOperator, RedirOperator as Op, type Node, type Redirect, type WordPart } from "sh-syntax/sync";

// Quoting or escaping a metacharacter makes it part of a literal filename.
export function expands(parts: WordPart[]) {
  return parts.some((p) => p.type === "Lit" && /[*?[]/.test(p.value.replace(/\\./gs, "")));
}

export function piped(node: Node, parent: Node | null) {
  return (
    parent?.type === "BinaryCmd" &&
    (parent.op === BinCmdOperator.Pipe || parent.op === BinCmdOperator.PipeAll) &&
    parent.y === node
  );
}

export function isolated(node: Node, parent: Node | null) {
  return (
    node.type === "Subshell" ||
    node.type === "CmdSubst" ||
    node.type === "ProcSubst" ||
    node.type === "CoprocClause" ||
    (node.type === "Stmt" &&
      (node.background ||
        (parent?.type === "BinaryCmd" &&
          (parent.op === BinCmdOperator.Pipe || parent.op === BinCmdOperator.PipeAll))))
  );
}

const grep =
  "-e -f -A -B -C -m --regexp --file --after-context --before-context --context --max-count --exclude --include --exclude-dir";
const lines = "-n -c --lines --bytes";
const options: Record<string, string> = {
  cat: "",
  bat: "-l -r --language --line-range --style",
  head: lines,
  tail: lines + " -s --sleep-interval",
  fold: "-w --width",
  expand: "-t --tabs",
  unexpand: "-t --tabs",
  paste: "-d --delimiters",
  less: "-x -P",
  more: "-n",
  nl: "-b -d -f -h -i -l -n -s -v -w",
  cut: "-b -c -d -f --bytes --characters --delimiter --fields --output-delimiter",
  sort: "-k -t -S -T -o --key --field-separator --buffer-size --temporary-directory --output --parallel",
  uniq: "-f -s -w --skip-fields --skip-chars --check-chars",
  wc: "",
  tac: "-s --separator",
  strings: "-n -t -e --bytes --radix --encoding",
  grep,
  egrep: grep,
  fgrep: grep,
  rg:
    grep +
    " --color -E --encoding -r --replace --pre --pre-glob -g --glob --iglob -t --type -T --type-not -j --threads -d --max-depth --max-filesize -M --max-columns --path-separator --engine --regex-size-limit --dfa-size-limit --type-add --type-clear --sort --sortr --colors --context-separator --field-context-separator --field-match-separator --hostname-bin --hyperlink-format --ignore-file",
  sed: "-e -f --expression --file",
  awk: "-f -F -v",
  gawk: "-f -F -v",
};
const filters = new Set(["grep", "egrep", "fgrep", "rg", "sed", "awk", "gawk"]);
const dataOnly = new Set([
  "echo",
  "printf",
  "ls",
  "pwd",
  "test",
  "[",
  ":",
  "true",
  "false",
  "catch",
  "find",
  "basename",
  "dirname",
]);

// A value ends the option cluster. Its text must never select additional flags.
export function readerArguments(command: string, args: (string | null)[]) {
  const spec =
    command === "ls"
      ? "-I -T -w --ignore --hide --block-size --format --time --time-style --width --sort --tabsize --quoting-style --indicator-style"
      : Object.hasOwn(options, command)
        ? options[command]
        : "";
  const values = new Set(spec.split(" "));
  const positions: number[] = [];
  const flags: { flag: string; value?: string | null }[] = [];
  let end = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (end || !arg?.startsWith("-") || arg === "-") {
      positions.push(i);
      continue;
    }
    if (arg === "--") {
      end = true;
      continue;
    }
    if (arg.startsWith("--")) {
      const flag = arg.split("=", 1)[0];
      const value = arg.includes("=")
        ? arg.slice(flag.length + 1)
        : values.has(flag)
          ? (args[++i] ?? null)
          : undefined;
      flags.push({ flag, value });
      continue;
    }
    for (let j = 1; j < arg.length; j++) {
      const flag = "-" + arg[j];
      if (values.has(flag)) {
        flags.push({ flag, value: arg.slice(j + 1) || (args[++i] ?? null) });
        break;
      }
      flags.push({ flag });
    }
  }
  return { positions, flags };
}

function printOnly(program: string | null) {
  return !!program && /^(?:\d+(?:,\d+)?)?p$/.test(program);
}

// Restrict automatic attribution to familiar reader syntax. An unknown operation
// naming a potential file needs a person to decide whether it consumed the file.
export function operands(command: string, args: (string | null)[]) {
  if (!Object.hasOwn(options, command))
    return {
      reader: false,
      files: [],
      ambiguous: !dataOnly.has(command) && args.some((a) => a && /\.md$|[*?[]/.test(a)),
    };
  const { positions: files, flags } = readerArguments(command, args);
  if (command === "rg" && flags.some((f) => f.flag === "--files"))
    return { reader: false, files: [], ambiguous: false };
  let ambiguous = command === "awk" || command === "gawk" || flags.some((f) => f.value === null);
  if (filters.has(command)) {
    const scripts = flags.filter((f) => ["-e", "-f", "--regexp", "--file", "--expression"].includes(f.flag));
    if (!scripts.length) {
      const i = files.shift();
      if (command === "sed" && (i === undefined || !printOnly(args[i]))) ambiguous = true;
    } else if (
      command === "sed" &&
      scripts.some((f) => f.flag === "-f" || f.flag === "--file" || !printOnly(f.value ?? null))
    )
      ambiguous = true;
    if (command === "rg" && flags.some((f) => ["-r", "--replace", "--pre"].includes(f.flag)))
      ambiguous = true;
  }
  return { reader: true, files, ambiguous };
}

export function standardInput(redirs: Redirect[]) {
  const reads = new Set<number>([Op.RdrIn, Op.RdrInOut, Op.DplIn, Op.Hdoc, Op.DashHdoc, Op.WordHdoc]);
  return [...redirs].reverse().find((r) => (r.n ? r.n.value === "0" : reads.has(r.op)));
}
