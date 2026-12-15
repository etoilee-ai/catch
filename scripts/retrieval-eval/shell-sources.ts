import { posix } from "node:path";
import { RedirOperator as Op, type Stmt, type Redirect, type WordPart } from "sh-syntax/sync";
import { pattern, literalPattern } from "./shell-arguments.ts";
import { expands, operands, standardInput } from "./shell-files.ts";

type FileRef = { path: string; glob: boolean };
type Input = FileRef | "pipe" | null;

// Invalid comparisons can put an operand into the tool's combined stderr.
function quiet(command: string, args: (string | null)[]) {
  if ([":", "true", "false"].includes(command)) return true;
  if (command !== "test" && command !== "[") return false;
  if (command === "[" && args.at(-1) !== "]") return false;
  const fields = command === "[" ? args.slice(0, -1) : args;
  if (fields.includes(null)) return false;
  if (fields.length <= 1) return true;
  const integer = (s: string) => {
    if (!/^\s*[+-]?\d{1,19}\s*$/.test(s)) return false;
    const n = BigInt(s);
    return BigInt.asIntN(64, n) === n;
  };
  const [left, op, right] = fields as string[];
  if (fields.length === 2)
    return /^(?:!|-[abcdefgGhLknNOpSrsuwxz])$/.test(left) || (left === "-t" && integer(op));
  if (fields.length !== 3) return false;
  if (["=", "==", "!=", "<", ">", "-nt", "-ot", "-ef"].includes(op)) return true;
  return /^-(eq|ne|lt|le|gt|ge)$/.test(op) && integer(left) && integer(right);
}

// A shell opens redirects before the utility decides whether to consume its stdin.
// Keep opens distinct from files that could have supplied the observed text.
export function sourcesFor(work: string) {
  const attempts = new Set<FileRef>();
  const paths = new Set<string>();
  const patterns = new Set<string>();
  const dirs: { dir: string | null; command: string; args: (string | null)[]; globs: boolean[] }[] = [];
  const stack: Input[] = [];
  let sources = 0;
  let incomplete = false;
  function resolve(cwd: string | null, path: string) {
    const name = path.normalize("NFC");
    if (posix.isAbsolute(name)) return posix.normalize(name);
    return cwd && posix.join(cwd, name);
  }
  function file(cwd: string | null, name: string | null, glob: boolean) {
    if (name === null) {
      incomplete = true;
      return null;
    }
    if (!glob && !name.endsWith(".md")) return null;
    const full = resolve(cwd, name);
    if (!full) {
      incomplete = true;
      return null;
    }
    // Compare the path and its base in the same representation. The
    // trial root itself may contain characters such as brackets.
    const home = posix.join(work, "../home");
    const base =
      glob && name.normalize("NFC").startsWith(literalPattern(home) + "/") ? literalPattern(work) : work;
    return { path: posix.relative(base, full), glob };
  }
  function redirect(r: Redirect, cwd: string | null, decode: (parts: WordPart[]) => string | null) {
    if ((r.op !== Op.RdrIn && r.op !== Op.RdrInOut) || !r.word) return null;
    const { parts } = r.word;
    const glob = expands(parts);
    const opened = file(cwd, glob ? pattern(parts, decode) : decode(parts), glob);
    if (opened) attempts.add(opened);
    return opened;
  }
  function statement(
    stmt: Stmt,
    pipe: boolean,
    cwd: string | null,
    decode: (parts: WordPart[]) => string | null,
  ) {
    let input: Input = pipe ? "pipe" : (stack.at(-1) ?? null);
    const stdin = standardInput(stmt.redirs);
    for (const r of stmt.redirs) {
      const opened = redirect(r, cwd, decode);
      if (r === stdin) input = opened;
    }
    stack.push(input);
  }
  function record(ref: FileRef | null) {
    if (ref) (ref.glob ? patterns : paths).add(ref.path);
  }
  function command(executable: string, args: (string | null)[], globs: boolean[], cwd: string | null) {
    const { files, reader, ambiguous } = operands(executable, args);
    incomplete ||= ambiguous;
    const input = stack.at(-1);
    const consumes = reader && (!files.length || files.some((i) => args[i] === "-"));
    const named = files.filter((i) => args[i] !== "-");
    // Stdin-only filters pass through the upstream source. A programmable
    // filter can synthesize text, so its output needs manual verification.
    const silent = quiet(executable, args);
    const count = named.length + Number(!silent && (!reader || (consumes && input !== "pipe")));
    if (count && executable !== "pwd") dirs.push({ dir: cwd, command: executable, args, globs });
    sources += count;
    if (consumes && input && input !== "pipe") record(input);
    for (const i of named) record(file(cwd, args[i], globs[i]));
  }
  return {
    statement,
    redirect,
    leave: () => stack.pop(),
    command,
    resolve,
    result: () => ({ attempts, paths, patterns, dirs, incomplete, unique: sources === 1 }),
  };
}
