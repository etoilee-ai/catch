import type { Node, WordPart } from "sh-syntax/sync";

const directories = ["HOME", "CODEX_HOME", "CLAUDE_CONFIG_DIR"];

// Inspect only wrapper words consumed by invocation. Arguments of the nested
// program are data, not environment updates in the parent.
export function childRoots(parent: Set<string>, prefix: string[], names: (string | undefined)[]) {
  const changed = new Set(parent);
  for (const name of names) if (name) changed.add(name);
  for (const arg of prefix) {
    if (["-i", "--ignore-environment", "-"].includes(arg)) {
      for (const name of directories) changed.add(name);
    } else changed.add(arg.replace(/^(?:-u|--unset=)/, "").split("=")[0]);
  }
  return changed;
}

// The audit knows only the initial trial directories. Never substitute values
// supplied by trace text, even when a possibly executed assignment looks literal.
export function trialBindings(inherited: Set<string>) {
  const changed = new Set(inherited);
  const writes = new Set<string>();
  const globals = new Set<string>();
  function globalWrite(name: string) {
    globals.add(name);
    if (!locals.has(name)) changed.add(name);
  }
  const locals = new Set<string>();
  function write(name: string | undefined) {
    if (!name) return;
    changed.add(name);
    if (!locals.has(name)) writes.add(name);
  }
  function observe(
    node: Node,
    active: boolean,
    certain: boolean,
    decode: (parts: WordPart[]) => (string | null)[],
  ) {
    if (node.type === "WordIter") {
      write(node.name?.value);
      for (const name of node.names) write(name.value);
    }
    if (node.type === "CallExpr" && !node.args.length)
      for (const assign of node.assigns) {
        const parts = assign.index?.type === "Word" ? assign.index.parts : [];
        if (parts.length === 1 && parts[0].type === "Lit" && /^[1-9]\d*$/.test(parts[0].value)) continue;
        write(assign.name?.value);
      }
    if (node.type !== "DeclClause") return;
    const variant = node.variant?.value ?? "";
    const scoped = ["local", "declare", "typeset"].includes(variant);
    let options = true;
    let global = false;
    const words = [...node.args, ...node.assigns].flatMap((assign) =>
      assign.name ? [assign.name.value] : assign.value ? decode(assign.value.parts) : [],
    );
    for (const word of words) {
      if (word === null) {
        // After -- an operand can still shadow a name but cannot select -g.
        for (const name of directories) {
          if (scoped && (global || options)) globalWrite(name);
          if (active && scoped && !global) changed.add(name);
          else if (!global) write(name);
        }
        return;
      }
      if (options && word === "--") {
        options = false;
        continue;
      }
      if (options && word && /^[-+][a-zA-Z]+$/.test(word)) {
        if (scoped && word.includes("p")) return;
        // Bash's -g selects the target scope for the entire declaration.
        if (scoped && word.startsWith("-") && word.includes("g")) global = true;
        continue;
      }
      options = false;
      // An indexed write can affect the scalar value. Never evaluate a subscript.
      const name = /^([a-zA-Z_]\w*)(?:\[|\+?=|$)/.exec(word)?.[1];
      if (!name) continue;
      if (global) globalWrite(name);
      else {
        if (active && scoped) {
          if (certain) locals.add(name);
          changed.add(name);
        } else write(name);
      }
    }
  }
  return { changed, writes, write, observe, globals, globalWrite };
}
