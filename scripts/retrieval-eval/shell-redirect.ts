import { RedirOperator as Op, type CallExpr, type Node, type WordPart } from "sh-syntax/sync";

export type Decode = (parts: WordPart[]) => string | null;

const common =
  ". : [ alias bg break cd command continue echo eval exec exit export false fc fg getopts hash jobs kill pwd read readonly return set shift test times trap true type ulimit umask unalias unset wait";
const extended =
  " builtin declare dirs disown enable history let local logout popd printf pushd source suspend typeset";
const bash = new Set(
  (common + extended + " bind caller compgen complete compopt help mapfile readarray shopt").split(" "),
);
const zsh = new Set(
  (
    common +
    extended +
    " autoload bindkey bye chdir compadd comparguments compcall compctl compdescribe compfiles compgroups compquote compset comptags comptry compvalues disable echotc echoti emulate float functions getln integer limit log noglob print private pushln r rehash sched setopt ttyctl unfunction unhash unlimit unsetopt vared whence where which zcompile zformat zle zmodload zparseopts zregexparse zstyle"
  ).split(" "),
);
const sh = new Set((common + " local printf").split(" "));

// Modern Bash strips the command prefix before deciding where to open
// redirects. Older Bash versions differ. All failures require trace review.
export function childRedirect(
  cmd: CallExpr,
  shell: string,
  functions: ReadonlyMap<string, unknown>,
  decode: Decode,
) {
  let i = 0;
  const word = () => (cmd.args[i] ? decode(cmd.args[i].parts) : null);
  let name = word();
  if (!name || functions.has(name)) return false;
  if (shell === "sh") return !sh.has(name);
  while (name === "command") {
    i++;
    if (word() === "-p") i++;
    if (word() === "--") i++;
    else if (word()?.startsWith("-")) return false;
    name = word();
    if (!name) return false;
    if (shell === "zsh") return true;
  }
  return !(shell === "zsh" ? zsh : bash).has(name);
}

export function failedReturnRedirect(node: Node, decode: Decode) {
  if (node.type !== "Stmt") return false;
  // Track only explicit closes within this statement. Inherited descriptor
  // state cannot be recovered from a command string.
  const closed = new Set<number>();
  const input = new Set<number>([Op.RdrIn, Op.RdrInOut, Op.DplIn, Op.Hdoc, Op.DashHdoc, Op.WordHdoc]);
  for (const r of node.redirs) {
    const descriptor = r.word && decode(r.word.parts);
    if (descriptor === "" && r.op !== Op.Hdoc && r.op !== Op.DashHdoc && r.op !== Op.WordHdoc) return true;
    const fd = r.n ? Number(r.n.value) : input.has(r.op) ? 0 : 1;
    if (!Number.isInteger(fd)) continue;
    if (r.op === Op.DplIn || r.op === Op.DplOut) {
      if (descriptor === "-") {
        closed.add(fd);
        continue;
      }
      if (descriptor != null) {
        const source = /^(\d+)(-?)$/.exec(descriptor);
        if (!source) {
          if (r.op !== Op.DplOut || fd !== 1) return true;
          // A filename in >&file redirects both stdout and stderr.
          closed.delete(2);
        } else {
          const from = Number(source[1]);
          if (closed.has(from)) return true;
          closed.delete(fd);
          if (source[2]) closed.add(from);
          continue;
        }
      }
    }
    closed.delete(fd);
    if ([Op.RdrAll, Op.AppAll].some((op) => op === r.op)) closed.delete(2);
  }
  return false;
}
