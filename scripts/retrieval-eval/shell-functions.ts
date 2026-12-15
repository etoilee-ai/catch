import { shellStatus } from "./shell-status.ts";
import {
  walk,
  ParExpOperator as Op,
  BinCmdOperator,
  type Node,
  type ParamExp,
  type Stmt,
  type WordPart,
} from "sh-syntax/sync";
import { childRedirect, failedReturnRedirect, type Decode } from "./shell-redirect.ts";
import { isolated } from "./shell-files.ts";

// null is a single unknown field. Only an undefined tail can occupy multiple slots.
export type Positionals = (string | null | undefined)[];

// Only quoted positional references preserve field boundaries independently of IFS.
function parameters(
  parts: WordPart[],
  params: Positionals,
  nounset: boolean,
  quoted = false,
): Positionals | null | false {
  const part = parts[0];
  if (parts.length !== 1) return null;
  if (part?.type === "DblQuoted") return parameters(part.parts, params, nounset, true);
  if (
    part?.type !== "ParamExp" ||
    !part.param ||
    part.exp ||
    part.index ||
    part.slice ||
    part.repl ||
    part.length ||
    part.excl
  )
    return null;
  const key = part.param.value;
  if (!quoted) return null;
  if (key === "@") return params;
  if (!/^[1-9]\d*$/.test(key)) return null;
  const index = Number(key) - 1;
  const known = params.length - Number(params.at(-1) === undefined && params.length > 0);
  if (index < known) return [params[index]];
  if (known < params.length) return [null];
  // Under nounset the command cannot run with this missing operand.
  return nounset ? false : [""];
}

function positionalChange(command: string, args: Positionals, params: Positionals) {
  if (command === "set") {
    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      if (arg === "--") return args.slice(i + 1);
      if (arg && /^[-+][eux]+$/.test(arg)) continue;
      if ((arg === "-o" || arg === "+o") && ["nounset", "errexit", "posix"].includes(args[++i] ?? ""))
        continue;
      return null;
    }
    return params;
  }
  if (args.length > 1 || (args.length && !/^\d+$/.test(args[0] ?? ""))) return null;
  const count = Number(args[0] ?? 1);
  // A final undefined denotes an unknown-length suffix, never a consumable field.
  const known = params.length - Number(params.length > 0 && params.at(-1) === undefined);
  return count <= known ? params.slice(count) : null;
}

function optionChange(args: Positionals, current: boolean, option: "nounset" | "errexit" | "posix") {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!arg || arg === "--" || !/^[-+]/.test(arg)) break;
    if (arg.endsWith("o") && args[++i] === option) current = arg.startsWith("-");
    if (option !== "posix" && arg.includes(option === "nounset" ? "u" : "e")) current = arg.startsWith("-");
  }
  return current;
}

function conditional(node: Node, parent: Node | null) {
  return (
    node.type === "WhileClause" ||
    node.type === "ForClause" ||
    node.type === "CaseClause" ||
    node.type === "CaseItem" ||
    node.type === "RepeatClause" ||
    (parent?.type === "BinaryCmd" &&
      parent.y === node &&
      (parent.op === BinCmdOperator.AndStmt || parent.op === BinCmdOperator.OrStmt))
  );
}

// Functions and child programs share a stack and a total amount of work.
// Recorded text can reproduce the same child even without a function cycle.
export function expansionBudget() {
  let remaining = 256;
  let depth = 0;
  return (visit: () => void) => {
    if (depth >= 32 || remaining === 0) return false;
    remaining--;
    depth++;
    visit();
    depth--;
    return true;
  };
}

// Check the boundary only. Subscripts can contain nested array references,
// quoted keys and escaped closing brackets, and are never evaluated.
function indirectName(value: string) {
  if (/^(?:[a-zA-Z_]\w*|\d+|[@*#?$!-])$/.test(value)) return true;
  const start = /^[a-zA-Z_]\w*\[/.exec(value)?.[0].length;
  if (!start || !value.endsWith("]")) return false;
  let depth = 1;
  let quote = "";
  for (let i = start; i < value.length; i++) {
    const c = value[i];
    if (c === "\\" && quote !== "'") i++;
    else if (quote) {
      if (c === quote) quote = "";
    } else if (c === "'" || c === '"' || c === "`") quote = c;
    // The inner program has its own quoting and delimiters. Leave a dynamic
    // name for review rather than parsing data as shell syntax.
    else if (c === "$" && (value[i + 1] === "(" || value[i + 1] === "{")) return undefined;
    else if (c === "[") depth++;
    else if (c === "]" && --depth === 0) return i > start && i === value.length - 1;
  }
  return false;
}

// The same selection applies to the ordinary walk and to substitutions
// collected before a later fatal expansion.
function operand(part: ParamExp, params: Positionals, nounset: boolean) {
  if (!part.param || !/^[1-9]\d*$/.test(part.param.value)) return "unknown";
  const index = Number(part.param.value) - 1;
  const op = part.exp?.op;
  const value = params[index];
  const unknownTail = params.length > 0 && params.at(-1) === undefined;
  const emptyCounts =
    op === Op.AlternateUnsetOrNull ||
    op === Op.DefaultUnsetOrNull ||
    op === Op.ErrorUnsetOrNull ||
    op === Op.AssignUnsetOrNull;
  if ((unknownTail && value === undefined) || (emptyCounts && value === null)) return "unknown";
  const absent = index >= params.length || (emptyCounts && value === "");
  if (part.excl) {
    if (nounset && index >= params.length) return "unbound";
    // Do not look up any variable or evaluate a subscript from the trace.
    if (typeof value === "string" && indirectName(value) === false) return "unbound";
    return "unknown";
  }
  if (
    op === Op.RemSmallPrefix ||
    op === Op.RemLargePrefix ||
    op === Op.RemSmallSuffix ||
    op === Op.RemLargeSuffix
  ) {
    if (absent && nounset) return "unbound";
    if (value === null) return "unknown";
    return value ? "visit" : "skip";
  }
  if (op === Op.AlternateUnset || op === Op.AlternateUnsetOrNull) return absent ? "skip" : "visit";
  if (op === Op.DefaultUnset || op === Op.DefaultUnsetOrNull) return absent ? "visit" : "skip";
  // Bash cannot assign to a positional parameter.
  if (
    op === Op.ErrorUnset ||
    op === Op.ErrorUnsetOrNull ||
    op === Op.AssignUnset ||
    op === Op.AssignUnsetOrNull
  )
    return absent ? "fail" : "skip";
  return absent && nounset ? "unbound" : "visit";
}

// Collect only expansions that precede a definite failure. The caller retains
// the trace for manual verification of conditional and mixed-source activity.
function failedExpansion(
  node: Node,
  params: Positionals,
  nounset: boolean,
  functions: Frame["functions"],
  decode: Decode,
  shell: string,
) {
  const before: Node[] = [];
  function arithmetic(expression: Node) {
    let failed = false;
    walk(expression, (child) => {
      if (child.type !== "Word") return;
      failed ||= fails(child.parts);
      return false;
    });
    return failed;
  }
  function fails(parts: WordPart[]): boolean {
    return parts.some((part) => {
      if (part.type === "DblQuoted") return fails(part.parts);
      if (part.type === "ArithmExp") return arithmetic(part);
      if (part.type === "CmdSubst" || part.type === "ProcSubst") before.push(part);
      if (part.type !== "ParamExp") return false;
      if (part.index && arithmetic(part.index)) return true;
      const action = operand(part, params, nounset);
      if (action === "skip" || action === "unknown") return false;
      if (action === "unbound") return true;
      if (part.exp?.word && fails(part.exp.word.parts)) return true;
      return action === "fail";
    });
  }
  if (node.type !== "Stmt") return null;
  const cmd = node.cmd;
  if (cmd?.type === "CallExpr" && cmd.args.some((arg) => fails(arg.parts))) return { before, child: false };
  if (cmd?.type === "DeclClause" && cmd.args.some((arg) => arg.value && fails(arg.value.parts)))
    return { before, child: false };
  for (const r of node.redirs) {
    // The parser leaves the body literal when its delimiter is quoted.
    if (r.hdoc ? fails(r.hdoc.parts) : r.word && fails(r.word.parts)) {
      return { before, child: cmd?.type === "CallExpr" && childRedirect(cmd, shell, functions, decode) };
    }
    before.push(r);
  }
  if (cmd?.type === "CallExpr" && cmd.assigns.some((a) => a.value && fails(a.value.parts)))
    return { before, child: false };
  if (
    cmd?.type === "ForClause" &&
    cmd.loop?.type === "WordIter" &&
    cmd.loop.items.some((item) => fails(item.parts))
  )
    return { before, child: false };
  return null;
}

function skipped(node: Node, parent: Node | null, functions: Map<string, Stmt | null>) {
  if (parent?.type !== "BinaryCmd" || !parent.x || parent.y !== node) return false;
  const { cmd, negated, redirs } = parent.x;
  if (negated || redirs.length || cmd?.type !== "CallExpr" || cmd.assigns.length || cmd.args.length !== 1)
    return false;
  const parts = cmd.args[0].parts;
  if (parts.length !== 1 || parts[0].type !== "Lit" || functions.has(parts[0].value)) return false;
  return (
    (parent.op === BinCmdOperator.AndStmt && parts[0].value === "false") ||
    (parent.op === BinCmdOperator.OrStmt && parts[0].value === "true")
  );
}

function emptyLoop(node: Node, params: Positionals, nounset: boolean) {
  if (node.type !== "ForClause" || node.loop?.type !== "WordIter") return false;
  const { items, inPos } = node.loop;
  if (!items.length) return !!inPos.line || !params.length;
  return items.every((word) => {
    const fields = parameters(word.parts, params, nounset);
    return fields && fields.length === 0;
  });
}

function localOptions(node: Node) {
  return (
    node.type === "DeclClause" &&
    node.variant?.value === "local" &&
    node.args.some((a) => !a.name && a.value?.parts[0]?.type === "Lit" && a.value.parts[0].value === "-")
  );
}

type Options = { nounset: boolean; errexit: boolean; inherit: boolean };

function setOptions(prefix: Positionals, options: Options, uncertain: boolean): Options {
  return {
    inherit: optionChange(prefix, options.inherit, "posix"),
    nounset: optionChange(prefix, options.nounset, "nounset") || (uncertain && options.nounset),
    errexit: optionChange(prefix, options.errexit, "errexit") && (!uncertain || options.errexit),
  };
}

function shopt(args: Positionals, options: Options, uncertain: boolean) {
  const flag = args[0];
  if (uncertain || (flag !== "-s" && flag !== "-u")) return null;
  return { ...options, inherit: flag === "-s" };
}

function register(
  node: Extract<Node, { type: "FuncDecl" }>,
  functions: Frame["functions"],
  certain: boolean,
) {
  if (!node.name || !node.body) return;
  functions.set(node.name.value, certain ? node.body : null);
}

function parameterViews(current: () => [Positionals, boolean]) {
  const fields = (parts: WordPart[]) => parameters(parts, ...current());
  return {
    fields,
    parameters: (parts: WordPart[]) => fields(parts) || null,
    parameter(parts: WordPart[]) {
      const values = fields(parts);
      return values && values.length === 1 ? (values[0] ?? null) : null;
    },
  };
}

type Frame = {
  returned: "no" | "maybe" | "yes" | "failed";
  functions: Map<string, Stmt | null>;
  params: Positionals;
  options: Options;
  stopped: boolean;
  restore: Options | undefined;
  uncertain: Set<Node>;
};

export function functionFrames(
  expand: ReturnType<typeof expansionBudget>,
  initial: Positionals,
  options: Options,
  decode: Decode,
  shell: string,
) {
  const scopes = new Map<Node, Frame>();
  const changes = shellStatus();
  let uncertain = new Set<Node>();
  const active = new Set<Stmt>();
  let restore: Options | undefined;
  let functions = new Map<string, Stmt | null>();
  let params = initial;
  let stopped = false;
  const haltedBranches = new Set<Node>();
  let incomplete = false;
  let returned: Frame["returned"] = "no";
  function halt() {
    const branch = [...uncertain].at(-1);
    if (branch) {
      haltedBranches.add(branch);
      changes.halt(branch);
    } else if (returned === "no") stopped = true;
  }
  function enter(node: Node, parent: Node | null, prior: (node: Node) => void) {
    if (parent?.type === "IfClause" && node === parent.else) haltedBranches.delete(parent);
    if (stopped || haltedBranches.size || emptyLoop(node, params, options.nounset)) return false;
    if (skipped(node, parent, functions)) return false;
    if (parent?.type === "IfClause" && node === parent.then[0]) uncertain.add(parent);
    if (active.size && localOptions(node)) restore ??= options;
    if (node.type === "ParamExp" && (node.exp || node.excl)) {
      const action = operand(node, params, options.nounset);
      if (action === "unknown") {
        incomplete = true;
        if (node.index) prior(node.index);
      }
      if (action !== "visit") return false;
    }
    if (returned === "yes" || returned === "failed") return false;
    if (node.type === "FuncDecl") {
      const certain = !uncertain.size && returned === "no";
      register(node, functions, certain);
      incomplete ||= !certain;
      return false;
    }
    if (isolated(node, parent)) {
      scopes.set(node, { functions, params, returned, options, stopped, uncertain, restore });
      if (node.type === "CmdSubst" && shell === "bash" && !options.inherit)
        options = { ...options, errexit: false };
      restore = undefined;
      functions = new Map(functions);
      uncertain = new Set();
    }
    if (conditional(node, parent)) uncertain.add(node);

    // Argument expansion happens before redirects. A failed expansion aborts
    // this shell, including any caller in the same shell.
    const failure = failedExpansion(node, params, options.nounset, functions, decode, shell);
    if (failure) {
      incomplete = true;
      if (returned === "no") failure.before.forEach(prior);
      if (failure.child && !changes.exits(options.errexit, node, parent)) return false;
      halt();
      return false;
    }
    changes.enter(node, parent);
    return true;
  }
  function exit(node: Node) {
    if (changes.apply(node, options.errexit)) halt();
    uncertain.delete(node);
    haltedBranches.delete(node);
    const scope = scopes.get(node);
    if (scope) {
      changes.leave(node, stopped || returned === "failed");
      ({ functions, returned, params, options, stopped, restore, uncertain } = scope);
      scopes.delete(node);
    }
  }
  function call(
    name: string,
    prefix: Positionals,
    visit: (body: Stmt) => void,
    bypass: boolean,
    statement: Node | null,
  ) {
    const body = bypass ? undefined : functions.get(name);
    // Unknown shadowing must not fall through to a confirmed external call.
    if (body === null) return true;
    if (!body && statement && changes.literal(statement, name)) return true;
    if (!body && active.size && name === "return" && statement) {
      incomplete = true;
      const failed = failedReturnRedirect(statement, decode);
      // Redirects run first. A conditional return leaves possible fall-through.
      changes.set(statement, () => {
        if (failed) changes.fail();
        else returned = uncertain.size ? "maybe" : changes.returned(prefix);
      });
      return true;
    }
    if (!body && name === "shopt" && shell === "bash" && statement && prefix.includes("inherit_errexit")) {
      const next = shopt(prefix, options, !!uncertain.size);
      if (next) changes.set(statement, () => (options = next));
      else incomplete = true;
      return true;
    }
    if (!body && !["shift", "set"].includes(name)) return false;
    if (!statement || (!body && name === "set" && !prefix.length)) return false;
    if (prefix.some((value) => value == null)) incomplete = true;
    if (!body) {
      const nextOption = name === "set" ? setOptions(prefix, options, !!uncertain.size) : options;
      const next = uncertain.size ? null : positionalChange(name, prefix, params);
      if (!next) incomplete = true;
      // Arguments and redirects can contain substitutions that see the incoming list.
      changes.set(statement, () => {
        params = next ?? [undefined];
        options = nextOption;
        if (next && name === "set") changes.success();
      });
      return true;
    }
    if (active.has(body)) {
      incomplete = true;
      return true;
    }
    changes.set(statement, () => {
      const outer = params;
      const saved = restore;
      restore = undefined;
      const prior = returned;
      params = prefix;
      active.add(body);
      if (!expand(() => visit(body))) incomplete = true;
      active.delete(body);
      params = outer;
      options = restore ?? options;
      restore = saved;
      changes.endFunction(returned);
      returned = prior;
    });
    return true;
  }
  return {
    enter,
    exit,
    call,
    active: () => active.size > 0,
    reachable: () => returned === "no",
    possible: () => returned !== "yes" && returned !== "failed",
    certain: () => returned === "no" && !uncertain.size,
    incomplete: () => incomplete || changes.review(),
    ...parameterViews(() => [params, options.nounset]),
  };
}
