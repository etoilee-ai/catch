import { trialBindings, childRoots } from "./shell-bindings.ts";
import { expansionBudget, functionFrames, type Positionals } from "./shell-functions.ts";
import { sourcesFor } from "./shell-sources.ts";
import { commandFields, homeWord, positionals } from "./shell-arguments.ts";
import { standardInput, piped, isolated } from "./shell-files.ts";
import { posix } from "node:path";
import { isUtf8 } from "node:buffer";
import {
  type Node,
  type CallExpr,
  type Stmt,
  LangVariant,
  parse,
  walk,
  ParseError,
  RedirOperator as Op,
  type Redirect,
  type WordPart,
} from "sh-syntax/sync";

// Bash decodes escapes in $'...' before deciding which executable and arguments to use.
function ansiQuoted(value: string) {
  const simple: Record<string, string> = {
    a: "\x07",
    b: "\b",
    e: "\x1b",
    E: "\x1b",
    f: "\f",
    n: "\n",
    r: "\r",
    t: "\t",
    v: "\v",
    "\\": "\\",
    "'": "'",
    '"': '"',
    "?": "?",
    "\n": "",
  };
  // Octal and hex escapes supply individual bytes, including within UTF-8 sequences.
  const chunks: Buffer[] = [];
  for (const [raw, escape] of value.matchAll(
    /\\(x[\da-fA-F]{1,2}|u[\da-fA-F]{1,4}|U[\da-fA-F]{1,8}|[0-7]{1,3}|c.|.)|[^\\]+|\\/gs,
  )) {
    if (!escape) chunks.push(Buffer.from(raw));
    else if (/^[0-7]/.test(escape)) chunks.push(Buffer.from([parseInt(escape, 8)]));
    else if (escape.length === 1) chunks.push(Buffer.from(simple[escape] ?? raw));
    else if (escape[0] === "x") chunks.push(Buffer.from([parseInt(escape.slice(1), 16)]));
    else if (escape[0] === "c")
      chunks.push(Buffer.from([escape[1] === "?" ? 127 : escape.charCodeAt(1) & 31]));
    else {
      const point = parseInt(escape.slice(1), 16);
      if (point > 0x10ffff || (point >= 0xd800 && point <= 0xdfff)) return null;
      chunks.push(Buffer.from(String.fromCodePoint(point)));
    }
  }
  const bytes = Buffer.concat(chunks);
  const end = bytes.indexOf(0);
  const text = bytes.subarray(0, end < 0 ? bytes.length : end);
  return isUtf8(text) ? text.toString("utf8") : null;
}

// Inspect syntax only. Never expand variables, substitute commands or execute trace text.
function literal(parts: WordPart[], quoted = false, expansion: string | null = null): string | null {
  const values = parts.map((part) => {
    switch (part.type) {
      case "Lit":
        return part.value.replace(quoted ? /\\(["\\$`\n])/g : /\\(.)/gs, (_, c) => (c === "\n" ? "" : c));
      case "SglQuoted":
        return part.dollar ? ansiQuoted(part.value) : part.value;
      case "DblQuoted":
        return literal(part.parts, true, expansion);
      default:
        return expansion;
    }
  });
  return values.includes(null) ? null : values.join("");
}

// A dynamic value leaves a literal assignment name intact. A dynamic name
// or option does not identify which binding is written.
function declarationWord(parts: WordPart[]) {
  const word = literal(parts);
  if (word !== null) return word;
  const partial = literal(parts, false, "$");
  return partial && /^[a-zA-Z_]\w*(?:\[|\+?=)/.test(partial) ? partial : null;
}

// Only recognize known invocation options. Unrecognized forms require manual
// review, since an invalid option may prevent the entire program from running.
const portableOptions = new Set([
  "allexport",
  "monitor",
  "notify",
  "noclobber",
  "errexit",
  "noexec",
  "nounset",
  "xtrace",
  "verbose",
  "noglob",
]);
const shellOptions = new Set([...portableOptions, "posix", "pipefail"]);
const shoptOptions = new Set([
  "extglob",
  "globstar",
  "nullglob",
  "dotglob",
  "expand_aliases",
  "inherit_errexit",
]);

// An explicit command or script takes precedence over the data on stdin.
// null denotes a program we cannot verify from the trace alone.
function shellProgram(
  shell: string,
  fields: NonNullable<ReturnType<typeof commandFields>>,
  redirs: Redirect[],
) {
  const args = fields.map((f) => f.literal);
  const options = { nounset: false, errexit: false, inherit: false };
  let stdin = false;
  let noexec = false;
  let command = false;
  let shortOptions = false;
  let i = 0;
  for (; i < args.length; i++) {
    const arg = args[i];
    if (arg === null) return null;
    if (arg === "--" || arg === "-") {
      i++;
      break;
    }
    if (!/^[+-]/.test(arg)) break;
    // sh may be any POSIX implementation. Restrict non-Bash invocations
    // to common short forms instead of guessing support for Bash options.
    if (shell !== "bash") {
      const common = shell === "sh" ? /^(?:-[abcefmnosuvxC]+|\+[abefmnouvxC]+)$/ : /^-[ceflnusvx]+$/;
      if (!common.test(arg) || command) return null;
    }
    if (shortOptions && arg.startsWith("--")) return null;
    if (arg === "--help" || arg === "--version") return "";
    if (arg === "--posix") {
      options.inherit = true;
      continue;
    }
    if (arg === "--norc" || arg === "--noprofile") continue;
    if (!/^[+-][abcefhklmnoprstuvxBCEHOPT]+$/.test(arg)) return null;
    shortOptions = true;
    const enabled = arg.startsWith("-");
    for (const flag of arg.slice(1)) {
      if (flag === "c") command = true;
      if (flag === "n") noexec = enabled;
      if (flag === "u") options.nounset = enabled;
      if (flag === "e") options.errexit = enabled;
      if (flag === "s") stdin = enabled;
      if (flag === "o" || flag === "O") {
        const name = args[++i];
        const names = shell === "sh" ? portableOptions : flag === "o" ? shellOptions : shoptOptions;
        if (!name || !names.has(name)) return null;
        if (flag === "o" && name === "noexec") noexec = enabled;
        if (name === "posix" || name === "inherit_errexit") options.inherit = enabled;
        if (flag === "o" && (name === "nounset" || name === "errexit")) options[name] = enabled;
      }
    }
  }
  if (noexec) return "";
  // Bash consumes invocation options even after -c. Only the first operand is code.
  if (command) {
    const source = args[i];
    if (source == null || fields[i].glob) return null;
    // The first operand after the program becomes $0. An unresolved expansion
    // there can also consume or supply any number of following positions.
    const names = positionals(fields.slice(i + 1));
    const params = names.length && names[0] === undefined ? names : names.slice(1);
    return { source, params, options };
  }
  if (!stdin && i < args.length && args[i] !== "/dev/stdin") return null;
  const source = stdinProgram(redirs);
  if (source === null) return null;
  return { source, params: positionals(fields.slice(stdin ? i : i + 1)), options };
}

function stdinProgram(redirs: Redirect[]): string | null {
  const input = standardInput(redirs);
  if (input?.op === Op.WordHdoc && input.word) return literal(input.word.parts);
  if (!input?.hdoc || input.hdoc.parts.some((part) => part.type !== "Lit")) return null;
  const text = input.hdoc.parts.map((part) => (part.type === "Lit" ? part.value : "")).join("");
  return input.op === Op.DashHdoc ? text.replace(/^\t+/gm, "") : text;
}

// env options can take arguments that look like commands. Leave unsupported
// forms (including -S, which has its own quoting rules) for manual review.
function invocation(words: string[], shell: string, trialPath: boolean) {
  let i = 0;
  let builtins = true;
  let defaultLookup = -1;
  while (i < words.length) {
    const name = words[i].split("/").pop();
    if (builtins && (words[i] === "command" || words[i] === "exec")) {
      builtins = words[i] === "command";
      i++;
      const defaultPath = builtins && words[i] === "-p";
      if (defaultPath) i++;
      if (!builtins && shell !== "bash" && words[i] === "--") return null;
      if (words[i] === "--") i++;
      else if (words[i]?.startsWith("-")) return null;
      // The lookup override applies to this operand alone, never its children.
      if (defaultPath) defaultLookup = i;
      continue;
    }
    // Never interpret eval payloads or external scripts. With an unknown
    // search path, exempt only builtins whose arguments are data.
    if (builtins && ["eval", "source", "."].includes(words[i])) return null;
    const dataOnly =
      builtins && [":", "true", "false", "echo", "printf", "pwd", "cd", "test", "["].includes(words[i]);
    if (!dataOnly && !words[i].includes("/")) {
      if (i === defaultLookup) {
        if (name !== "sh" && name !== "env") return null;
      } else if (!trialPath) return null;
    }
    if (name !== "env") return { index: i, trialPath, builtins };
    builtins = false;
    i++;
    while (words[i]?.startsWith("-")) {
      const option = words[i++];
      if (option === "-") trialPath = false;
      if (option === "--" || option === "-") break;
      if (option === "--help" || option === "--version") return { index: -1, trialPath };
      if (["-i", "--ignore-environment", "-uPATH", "--unset=PATH"].includes(option)) {
        trialPath = false;
        continue;
      }
      if (/^(?:-u|--unset=)[A-Za-z_]\w*$/.test(option)) continue;
      if (option === "-u" || option === "--unset") {
        if (words[i] === "PATH") trialPath = false;
        if (!/^[A-Za-z_]\w*$/.test(words[i++] ?? "")) return null;
        continue;
      }
      return null;
    }
    while (words[i]?.includes("=")) {
      if (words[i].startsWith("PATH=") || words[i].split("=", 1)[0].includes("$")) trialPath = false;
      i++;
    }
  }
  return { index: -1, trialPath };
}

export function auditShell(input: string) {
  const { calls, incomplete } = auditTool(input);
  return { calls, incomplete };
}

// Only the trial's own fixed directories can be inferred without running a shell.
function trialPathWord(parts: WordPart[], work: string, changed: Set<string>): string | null {
  const home = posix.join(work, "../home");
  const roots: Record<string, string> = {
    HOME: home,
    CODEX_HOME: home + "/.codex",
    CLAUDE_CONFIG_DIR: home + "/.claude",
  };
  const first = parts[0];
  if (first?.type === "DblQuoted") {
    const inner = trialPathWord(first.parts, work, changed);
    const tail = literal(parts.slice(1));
    return inner !== null && tail !== null ? inner + tail : null;
  }
  if (
    first?.type === "ParamExp" &&
    first.param &&
    !first.exp &&
    !first.repl &&
    !first.index &&
    !first.slice &&
    !first.length &&
    !first.excl &&
    !changed.has(first.param.value) &&
    Object.hasOwn(roots, first.param.value)
  ) {
    const tail = literal(parts.slice(1));
    if (tail !== null) return roots[first.param.value] + tail;
  }
  return null;
}

function parseScript(source: string, shell: string) {
  const variant =
    shell === "sh" ? LangVariant.LangPOSIX : shell === "zsh" ? LangVariant.LangZsh : LangVariant.LangBash;
  let incomplete = false;
  let tree;
  try {
    tree = parse(source, { variant });
    // Only flag dollar quotes interpreted as syntax in the alternate dialect.
    if (shell === "sh" && source.includes("$'")) {
      walk(parse(source), (node) => {
        if (node.type === "SglQuoted" && node.dollar) incomplete = true;
      });
    }
  } catch (error) {
    if (!(error instanceof ParseError)) throw error;
    // An alternate dialect can fail even though the selected parse succeeded.
    incomplete = true;
    if (!tree) return null;
  }
  // A trace supplies one status for the whole shell tool. Attribute it
  // only through a chain of single foreground commands. File redirects
  // can fail before the command starts.
  const stmt = tree.stmts[0];
  const simple = !(
    tree.stmts.length !== 1 ||
    stmt.cmd?.type !== "CallExpr" ||
    stmt.negated ||
    stmt.background ||
    stmt.coprocess ||
    stmt.disown ||
    stmt.redirs.some((r) => r.op !== Op.Hdoc && r.op !== Op.DashHdoc && r.op !== Op.WordHdoc)
  );
  return { tree, stmt, simple, incomplete };
}

function resolveInvocation(
  node: CallExpr,
  fields: ReturnType<typeof commandFields>,
  shell: string,
  trialPath: boolean,
) {
  // Keep fixed path suffixes and env assignment prefixes, but never parse
  // a reconstructed word as a shell program.
  if (!fields) return null;
  const words = fields.map((field) => field.text);
  const target = invocation(words, shell, trialPath && !node.assigns.some((a) => a.name?.value === "PATH"));
  if (target === null) {
    return null;
  }
  const { index } = target;
  const prefix = index < 0 ? fields : fields.slice(0, index + 1);
  if (prefix.some((field) => field.split)) {
    return null;
  }
  return { words, target, index, fields, args: fields.slice(index + 1) };
}

export function auditTool(input: string, workPath = "/work") {
  const work = workPath.normalize("NFC");
  let simple = true;
  const calls: string[][] = [];
  let incomplete = false;
  const files = sourcesFor(work);
  const expand = expansionBudget();
  function inspect(
    source: string,
    shell = "bash",
    trialPath = true,
    cwd: string | null = work,
    inherited = new Set<string>(),
    initial: Positionals = [],
    options = { nounset: false, errexit: false, inherit: false },
  ) {
    let roots = trialBindings(inherited);
    const parsed = parseScript(source, shell);
    if (!parsed) {
      incomplete = true;
      return;
    }
    const { tree, stmt } = parsed;
    incomplete ||= parsed.incomplete;
    simple &&= parsed.simple;
    const scopes = new Map<Node, { cwd: string | null; roots: typeof roots }>();
    const opened = new Set<Stmt>();
    const frames = functionFrames(expand, initial, options, decode, shell);
    function decode(parts: WordPart[]) {
      const path = literal(parts) ?? trialPathWord(parts, work, roots.changed) ?? frames.parameter(parts);
      return homeWord(parts, path, work, roots.changed);
    }
    function prior(node: Node) {
      if (node.type === "Redirect") files.redirect(node, cwd, decode);
      else walk(node, visitor);
    }
    const visitor = {
      enter(node: Node, parent: Node | null): boolean | void {
        if (node.type === "CmdSubst" || node.type === "ProcSubst") simple = false;
        if (!frames.enter(node, parent, prior)) return false;
        if (isolated(node, parent)) {
          scopes.set(node, { cwd, roots });
          roots = trialBindings(roots.changed);
        }
        if (!frames.possible()) return;
        roots.observe(
          node,
          frames.active(),
          frames.certain(),
          (parts) => frames.parameters(parts)?.map((value) => value ?? null) ?? [declarationWord(parts)],
        );
        if (node.type === "Stmt" && frames.reachable()) {
          opened.add(node);
          files.statement(node, piped(node, parent), cwd, decode);
        }
        if (node.type !== "CallExpr") return;
        if (node !== stmt.cmd) simple = false;
        const assigned = node.assigns.map((a) => a.name?.value);
        const expanded = commandFields(node.args, frames.fields, literal, decode);
        const resolved = resolveInvocation(node, expanded, shell, trialPath);
        if (!resolved) {
          incomplete = true;
          return;
        }
        const { words, target, index, fields, args: operands } = resolved;
        if (index < 0) return;
        const executable = words[index].split("/").pop()!;
        if (fields[index].literal === null && executable.includes("$")) incomplete = true;
        const child = childRoots(roots.changed, words.slice(0, index), assigned);
        if (
          target.builtins &&
          frames.call(
            words[index],
            positionals(operands),
            (body) => {
              const outer = roots;
              roots = trialBindings(child);
              walk(body, visitor);
              for (const name of roots.writes) if (!assigned.includes(name)) outer.write(name);
              for (const name of roots.globals) outer.globalWrite(name);
              roots = outer;
            },
            index !== 0,
            parent,
          )
        )
          return;
        if (target.builtins && ["unset", "read"].includes(words[index]))
          for (const name of words.slice(index + 1)) roots.write(name);
        if (frames.active() && fields.some((f) => f.value === null)) incomplete = true;
        // Possible fall-through can invalidate later bindings without proving any access.
        if (!frames.reachable()) {
          if (["cd", "pushd", "popd"].includes(executable)) cwd = null;
          return;
        }
        if (executable === "catch") calls.push(words.slice(index + 1));
        if (/^(?:sh|bash|zsh)$/.test(executable)) {
          const script = shellProgram(executable, operands, parent?.type === "Stmt" ? parent.redirs : []);
          if (script === null) incomplete = true;
          else if (
            script &&
            !expand(() =>
              inspect(script.source, executable, target.trialPath, cwd, child, script.params, script.options),
            )
          )
            incomplete = true;
        } else {
          // Decode literal arguments only. A mention in output is not a tool input.
          const args = operands.map((field) => field.value);
          if (executable === "cd" || executable === "pushd" || executable === "popd") {
            const [dest, ...rest] = args[0] === "--" ? args.slice(1) : args;
            cwd =
              executable === "cd" && dest && !rest.length && !/^(-|~(?!\/|$))|[*?[]/.test(dest)
                ? files.resolve(cwd, dest)
                : null;
            if (!cwd) incomplete = true;
          } else {
            const globs = operands.map((field) => field.glob);
            files.command(executable, args, globs, cwd);
          }
        }
      },
      exit(node: Node) {
        frames.exit(node);
        if (node.type === "Stmt" && opened.delete(node)) files.leave();
        const scope = scopes.get(node);
        if (scope) {
          cwd = scope.cwd;
          roots = scope.roots;
          scopes.delete(node);
        }
      },
    };
    walk(tree, visitor);
    incomplete ||= frames.incomplete();
  }
  if (input) inspect(input);
  return auditResult(files, calls, simple, incomplete);
}

type Sources = ReturnType<typeof sourcesFor>;

function auditResult(files: Sources, calls: string[][], simple: boolean, partial: boolean) {
  const result = files.result();
  const incomplete = partial || result.incomplete;
  return {
    calls,
    incomplete,
    needsReview: incomplete || !simple,
    paths: result.paths,
    patterns: result.patterns,
    attempts: result.attempts,
    outputDirs: result.dirs,
    uniqueSource: result.unique && !incomplete,
    catchStatus: simple && !incomplete && calls.length === 1,
  };
}
