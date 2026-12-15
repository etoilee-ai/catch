import { BinCmdOperator, type Node, type Stmt } from "sh-syntax/sync";
import type { Positionals } from "./shell-functions.ts";

function returnStatus(args: Positionals, last: Status) {
  const values = args[0] === "--" ? args.slice(1) : args;
  const status = values[0]?.trim();
  if (!values.length && last === "failure") return "failed";
  if (status == null) return "yes";
  if (values.length !== 1 || !/^[-+]?\d+$/.test(status)) return "failed";
  const n = BigInt(status);
  return BigInt.asIntN(64, n) !== n || BigInt.asUintN(8, n) !== 0n ? "failed" : "yes";
}

// The status of these statements is explicitly tested. A function invoked
// there also runs its body with errexit suppressed.
function testsStatus(node: Node, parent: Node | null) {
  if (node.type !== "Stmt") return false;
  if (node.negated) return true;
  if (parent?.type === "BinaryCmd") return node === parent.x;
  if (parent?.type === "IfClause" || parent?.type === "WhileClause") return parent.cond.includes(node);
  return false;
}

type Status = "success" | "failure" | "unknown";

function invert(status: Status): Status {
  if (status === "unknown") return status;
  return status === "success" ? "failure" : "success";
}

// Preserve an unknown exit status. In particular, negation cannot turn
// an arbitrary utility into a known failure.
export function shellStatus() {
  const changes = new Map<Node, () => void>();
  const tested = new Set<Node>();
  const stack: { node: Stmt; status: Status; prior: Status }[] = [];
  const outcomes = new Map<Node, Status>();
  let last: Status = "unknown";
  let review = false;
  const halted = new Set<Node>();
  const short = new Set<Node>();
  let pending = false;

  function set(status: Status) {
    const frame = stack.at(-1);
    if (frame) frame.status = status;
  }

  function exits(enabled: boolean, node?: Node, parent: Node | null = null) {
    return enabled && !tested.size && !(node && testsStatus(node, parent));
  }

  function compound(stmt: Stmt, status: Status) {
    const cmd = stmt.cmd;
    if (cmd?.type === "Block") return last;
    if (cmd?.type === "BinaryCmd") {
      const left = outcomes.get(cmd.x!);
      if (cmd.op === BinCmdOperator.AndStmt || cmd.op === BinCmdOperator.OrStmt) {
        if (left === "unknown" || left === undefined) return "unknown";
        if ((cmd.op === BinCmdOperator.AndStmt) === (left === "failure")) {
          short.add(stmt);
          return left;
        }
      }
      return outcomes.get(cmd.y!) ?? "unknown";
    }
    if (cmd?.type === "IfClause") return outcomes.get(cmd) ?? "unknown";
    return status;
  }
  function branch(node: Extract<Node, { type: "IfClause" }>, enabled: boolean) {
    const yes = halted.delete(node) ? "failure" : (outcomes.get(node.then.at(-1)!) ?? "unknown");
    const no = node.else ? (outcomes.get(node.else) ?? "unknown") : "success";
    const condition = outcomes.get(node.cond.at(-1)!);
    const result =
      !node.cond.length || condition === "success"
        ? yes
        : condition === "failure"
          ? no
          : yes === no
            ? yes
            : "unknown";
    if (enabled && condition === "unknown" && node.cond.length) review = true;
    outcomes.set(node, result);
  }
  return {
    set: (node: Node, effect: () => void) => changes.set(node, effect),
    fail: () => set("failure"),
    success: () => set("success"),
    halt: (arm: Node) => halted.add(arm),
    literal(node: Node, name: string) {
      if (![":", "true", "false"].includes(name)) return false;
      changes.set(node, () => set(name === "false" ? "failure" : "success"));
      return true;
    },
    returned: (args: Positionals) => returnStatus(args, stack.at(-1)?.prior ?? "unknown"),
    endFunction: (returned: string) =>
      set(returned === "failed" ? "failure" : returned === "yes" ? "success" : last),
    exits,
    review: () => review,
    enter(node: Node, parent: Node | null) {
      if (testsStatus(node, parent)) tested.add(node);
      if (node.type === "Stmt") {
        // Only a following statement can depend on an unknown exit code.
        if (pending) review = true;
        pending = false;
        stack.push({ node, status: "unknown", prior: last });
      }
      if (node.type === "CmdSubst" || node.type === "Subshell") last = "unknown";
    },
    apply(node: Node, enabled: boolean) {
      const change = changes.get(node);
      changes.delete(node);
      change?.();
      let stop = false;
      if (node.type === "IfClause") branch(node, enabled);
      if (node.type === "Stmt" && stack.at(-1)?.node === node) {
        const status = compound(node, stack.pop()!.status);
        last = node.background ? "success" : node.negated ? invert(status) : status;
        outcomes.set(node, last);
        const sensitive = !short.delete(node) && exits(enabled);
        pending = sensitive && last === "unknown";
        stop = sensitive && last === "failure";
      }
      tested.delete(node);
      return stop;
    },
    leave(node: Node, terminated: boolean) {
      const status = terminated ? "failure" : last;
      const cmd = stack.at(-1)?.node.cmd;
      if (node.type === "CmdSubst" && cmd?.type === "CallExpr" && !cmd.args.length && cmd.assigns.length)
        set(status);
      if (node.type === "Subshell") set(status);
    },
  };
}
