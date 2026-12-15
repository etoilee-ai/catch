import assert from "node:assert/strict";
import { matchesPath } from "./shell-arguments.ts";
import { test } from "node:test";
import { auditShell, auditTool } from "./shell-audit.ts";

test("a bare dash ends the env option list", () => {
  assert.equal(auditShell("env - -i catch -h").calls.length, 0);
  assert.deepEqual(auditShell("env - /trial/bin/catch -h").calls, [["-h"]]);
});

test("only the shell itself can supply its command and exec builtins", () => {
  for (const name of ["exec", "command"]) {
    assert.equal(auditShell(`env ${name} catch -h`).calls.length, 0);
    assert.equal(auditShell(`/tmp/${name} catch -h`).calls.length, 0);
    assert.equal(auditShell(`${name} catch -h`).calls.length, 1);
  }
});

test("env can use an assignment with an empty name", () => {
  assert.deepEqual(auditShell("env =value catch -h").calls, [["-h"]]);
});

test("a quoted indexed element still supplies a single path", () => {
  for (const cmd of ['"${dirs[0]}/catch" -h', 'env LANG="${languages[2]}" catch -h']) {
    assert.deepEqual(auditShell(cmd), { calls: [["-h"]], incomplete: false }, cmd);
  }
});

test("dollar quotes in comments and data are not dialect-specific syntax", () => {
  for (const script of ["echo ok # $'example'", "echo \"$'example'\"", "cat <<'TEXT'\n$'text'\nTEXT"]) {
    const audit = auditShell(`sh <<'END'\n${script}\nEND\n`);
    assert.deepEqual(audit, { calls: [], incomplete: false }, script);
  }
});

test("command preserves builtin lookup until exec or env launches a utility", () => {
  for (const cmd of ["command exec catch -h", "command command catch -h", "command -- exec -- catch -h"]) {
    assert.deepEqual(auditShell(cmd), { calls: [["-h"]], incomplete: false }, cmd);
  }
  for (const cmd of ["exec command catch -h", "command env exec catch -h", "env command exec catch -h"]) {
    assert.equal(auditShell(cmd).calls.length, 0, cmd);
  }
});

test("portable sh flags and named options preserve the actual command", () => {
  for (const opts of ["-a", "-o errexit", "-o allexport", "-eu", "-C", "-o noclobber", "+e"]) {
    assert.deepEqual(auditShell(`sh ${opts} -c 'catch -h'`), { calls: [["-h"]], incomplete: false }, opts);
  }
  assert.deepEqual(auditShell("sh -o noexec -c 'catch -h'"), { calls: [], incomplete: false });
  assert.deepEqual(auditShell("sh -o posix -c 'catch -h'"), { calls: [], incomplete: true });
});

test("a failed alternate parse keeps the POSIX call and requires review", () => {
  const cmd = "sh <<'END'\necho $'test\\'; catch -h\nEND\n";
  assert.deepEqual(auditShell(cmd), { calls: [["-h"]], incomplete: true });
});

test("exec -- is implementation dependent in sh", () => {
  assert.deepEqual(auditShell("sh -c 'command exec -- catch -h'"), { calls: [], incomplete: true });
  assert.deepEqual(auditShell("bash -c 'command exec -- catch -h'").calls, [["-h"]]);
});

test("command -p preserves builtin lookup", () => {
  assert.deepEqual(auditShell("command -p exec catch -h").calls, [["-h"]]);
  assert.deepEqual(auditShell("command -p -- /trial/bin/catch -h").calls, [["-h"]]);
  assert.equal(auditShell("command -p -v catch").calls.length, 0);
});

test("job notification options are equivalent", () => {
  assert.deepEqual(auditShell("sh -o notify -c 'catch -h'"), auditShell("sh -b -c 'catch -h'"));
});

test("command -p resolves the standard utility, not the program launched by it", () => {
  for (const cmd of [
    "command -p sh -c '/trial/bin/catch -h'",
    "command -p -- env /trial/bin/catch -h",
    "command -p env catch -h",
    "command -p sh -c 'catch -h'",
  ]) {
    assert.deepEqual(auditShell(cmd), { calls: [["-h"]], incomplete: false }, cmd);
  }
  assert.deepEqual(auditShell("command -p -- catch -h"), { calls: [], incomplete: true });
});

test("a changed utility path cannot establish that a bare Catch invocation reached the trial binary", () => {
  for (const prefix of [
    "command -p env PATH=/dev/null",
    "env -i",
    "env --ignore-environment",
    "env -",
    "env -u PATH",
    "env -uPATH",
    "env --unset=PATH",
    "env --unset PATH",
    'env PATH="$other"',
    "PATH=/empty",
  ]) {
    assert.deepEqual(auditShell(`${prefix} catch -h`), { calls: [], incomplete: true }, prefix);
    assert.deepEqual(
      auditShell(`${prefix} /trial/bin/catch -h`),
      { calls: [["-h"]], incomplete: false },
      prefix,
    );
  }
  assert.deepEqual(auditShell("env -i /bin/sh -c 'catch -h'"), { calls: [], incomplete: true });
  assert.deepEqual(auditShell("env -u LANG catch -h"), { calls: [["-h"]], incomplete: false });
});

test("command -p resolves only the immediate utility independently of the inherited path", () => {
  for (const wrapper of ["env", "sh -c"]) {
    const prefix = `PATH=/empty command -p ${wrapper}`;
    assert.deepEqual(auditShell(`${prefix} /trial/bin/catch`), { calls: [[]], incomplete: false });
    assert.deepEqual(auditShell(`${prefix} catch`), { calls: [], incomplete: true });
  }
  assert.deepEqual(auditShell("PATH=/empty command -p env /trial/bin/catch -h").calls, [["-h"]]);
});

test("PATH changes alone do not require review for unrelated shell builtins", () => {
  for (const cmd of [
    "PATH=/empty echo catch",
    "PATH=/empty cd /",
    "PATH=/empty command -p printf catch",
    "PATH=/empty :",
  ]) {
    assert.deepEqual(auditShell(cmd), { calls: [], incomplete: false }, cmd);
  }
  assert.deepEqual(auditShell("PATH=/empty exec catch -h"), { calls: [], incomplete: true });
});

test("code passed as data to an unmodeled executor needs manual review", () => {
  for (const cmd of [
    "PATH=/empty eval '/trial/bin/catch -h'",
    "command -p eval '/trial/bin/catch -h'",
    'eval "$script"',
    "PATH=/empty . script.sh",
    "command -p xargs /trial/bin/catch",
  ]) {
    assert.deepEqual(auditShell(cmd), { calls: [], incomplete: true }, cmd);
  }
  assert.deepEqual(auditShell("command -p echo '/trial/bin/catch -h'"), { calls: [], incomplete: false });
});

test("a child shell cannot inspect its own program indefinitely", () => {
  const script = 'test -n "$1" || bash -c "$1" _ "$1"';
  const audit = auditShell("bash -c '" + script + "' _ '" + script + "'");
  assert.equal(audit.incomplete, true);
});

test("a fatal nounset expansion stops the affected shell only", () => {
  const bad = 'echo "$1"; catch search unreachable';
  for (const script of [
    "bash -uc '" + bad + "'",
    "set -u; (" + bad + ")",
    "bash -uc 'f() { " + bad + "; }; f; catch search unreachable'",
  ]) {
    assert.deepEqual(
      auditShell(script + "; catch search parent"),
      { calls: [["search", "parent"]], incomplete: true },
      script,
    );
  }
});

test("nounset also aborts the shell on a missing assignment value", () => {
  assert.deepEqual(auditShell('set -u; x="$1"; catch unreachable'), { calls: [], incomplete: true });
});

test("parameter failures leave ambiguous preceding activity for manual review", () => {
  for (const script of [
    'set -u; echo "$(catch search topic)" "$1"',
    'set -u; cat < SKILL.md < "$1"',
    "set -u; catch search topic <<EOF\n$1\nEOF\n",
    'set -u; echo "${#1}"; catch search unreachable',
    'echo "${1:?missing}"; catch search unreachable',
    'set -u; true && { echo "$1"; catch search unreachable; }',
  ]) {
    const audit = auditShell(script);
    assert.equal(audit.incomplete, true, script);
    assert.equal(
      audit.calls.some((call) => call.includes("unreachable")),
      false,
      script,
    );
  }
  for (const script of [
    "set -u; catch search topic <<'EOF'\n$1\nEOF\n",
    'set -u; echo "${1:-default}"; catch search topic',
    'set -u; false && { echo "$1"; catch search unreachable; }; catch search topic',
  ])
    assert.deepEqual(auditShell(script).calls, [["search", "topic"]], script);
});

test("command substitutions preceding the failed expansion still run", () => {
  assert.deepEqual(auditShell('set -u; echo "$(catch search before)" "$1" "$(catch search after)"').calls, [
    ["search", "before"],
  ]);
});

test("a fatal expansion stays within a child shell or a single conditional arm", () => {
  for (const script of [
    'set -u; true && { (echo "$1"); catch ok; }',
    'set -u; if test "$x"; then echo "$1"; catch bad; else catch ok; fi',
    'set -u; case $x in a) echo "$1"; catch bad;; b) catch ok;; esac',
  ])
    assert.deepEqual(auditShell(script).calls, [["ok"]], script);
});

test("only selected positional operands expand before a failure", () => {
  for (const script of [
    'echo "${1:-${2:?missing}}"; catch search later',
    'set -- value; echo "${1:+${2:?missing}}"; catch search later',
    'set -- ""; echo "${1:-${2:?missing}}"; catch search later',
  ])
    assert.deepEqual(auditShell(script), { calls: [], incomplete: true }, script);
  assert.deepEqual(auditShell('echo "${1:?$(catch search before)}"; catch search later'), {
    calls: [["search", "before"]],
    incomplete: true,
  });
  for (const script of [
    'set -- ok; echo "${1:-$(catch skipped)}"; catch ok',
    'set -- ""; echo "${1-$(catch skipped)}"; catch ok',
    'echo "${1:+$(catch skipped)}"; catch ok',
    'set -- ok; echo "${1:?$(catch skipped)}"; catch ok',
  ])
    assert.deepEqual(auditShell(script).calls, [["ok"]], script);
  assert.deepEqual(auditShell('echo "${1:-$(catch selected)}"').calls, [["selected"]]);
  assert.deepEqual(auditShell('echo "${HOME:-${1:?unused}}"; catch ok'), {
    calls: [["ok"]],
    incomplete: true,
  });
});

test("the incoming positional list selects set operands", () => {
  assert.deepEqual(auditShell('set -- "${1-$(catch search selected)}"').calls, [["search", "selected"]]);
  assert.deepEqual(auditShell('set -- old; set -- "${1-$(catch skipped)}"').calls, []);
});

test("only a bound positional supplies a pattern-removal operand", () => {
  for (const op of ["%", "%%", "#", "##"]) {
    const command = 'echo "${1' + op + '$(catch pattern)}"';
    assert.deepEqual(auditShell(command).calls, []);
    assert.deepEqual(auditShell("set -- ''; " + command).calls, []);
    assert.deepEqual(auditShell("set -- value; " + command).calls, [["pattern"]]);
    assert.deepEqual(auditShell("set -u; " + command + "; catch later"), { calls: [], incomplete: true });
  }
});

test("a missing source of an indirect expansion stops a nounset shell", () => {
  assert.deepEqual(auditShell('set -u; echo "${!1}"; catch later'), { calls: [], incomplete: true });
});

test("an expansion error in the loop list precedes loop entry", () => {
  assert.deepEqual(auditShell('for x in "${1:?$(catch before)}"; do catch body; done; catch later'), {
    calls: [["before"]],
    incomplete: true,
  });
});

test("invalid indirect names fail before a later invocation", () => {
  const cmd = 'echo "${!1}"; catch later';
  for (const name of ["not a name", "", "bad-name"])
    assert.deepEqual(auditShell("set -- '" + name + "'; " + cmd), { calls: [], incomplete: true });
  for (const setup of ["set --", "set -- ref", "set -- 'ref[0]'"])
    assert.deepEqual(auditShell(setup + "; " + cmd).calls, [["later"]]);
});

test("function options affect later statements but not the arguments or redirects", () => {
  for (const arg of ['"$(echo "$1"; catch before)"', '< "$(echo "$1"; catch before >&2; echo /dev/null)"']) {
    const script = "set --; f() { set -u; catch body; }; f " + arg + '; echo "$1"; catch after';
    assert.deepEqual(auditShell(script).calls, [["before"], ["body"]], script);
  }
});

test("a failing loop list preserves earlier arithmetic substitutions", () => {
  const cmd =
    'for x in "$(( $(catch early >/dev/null; echo 1) ))" "${1:?}" "$(catch late)"; do catch body; done';
  assert.deepEqual(auditShell(cmd), { calls: [["early"]], incomplete: true });
});

test("a single complete indirect subscript remains unresolved without evaluating it", () => {
  for (const name of ["ref[0][0]", "ref[0]tail[1]", "ref[outer[1]", "ref[]"]) {
    const cmd = "set -- '" + name + '\'; echo "${!1}"; catch later';
    assert.deepEqual(auditShell(cmd), { calls: [], incomplete: true }, name);
  }
  for (const name of ["ref[0]", "ref[outer[0]]", 'ref["key]"]', "ref[abc def]", "ref[$(catch data)]"]) {
    const cmd = "set -- '" + name + '\'; echo "${!1}"; catch later';
    assert.deepEqual(auditShell(cmd), { calls: [["later"]], incomplete: true }, name);
  }
});

test("return takes effect after the status and redirections are expanded", () => {
  for (const args of ['"$(catch before >/dev/null; echo 0)"', '0 < "$(catch before >&2; echo /dev/null)"']) {
    assert.deepEqual(auditShell("f() { return " + args + "; catch after; }; f; catch parent").calls, [
      ["before"],
      ["parent"],
    ]);
  }
});

test("only a parsed subscript contributes calls to an indirect lookup", () => {
  const lookup = 'echo "${!arr[$(catch search topic >/dev/null; echo 0)]}"';
  for (const suffix of ["", ' "${1:?missing}"'])
    assert.deepEqual(auditShell("arr=(target); target=value; " + lookup + suffix), {
      calls: [["search", "topic"]],
      incomplete: true,
    });
});

test("brackets inside a dynamic subscript do not end an indirect name", () => {
  const data = "ref[$(: ]; catch data; echo 0)]";
  const cmd = "ref=(value); set -- '" + data + '\'; echo "${!1}"; catch later';
  assert.deepEqual(auditShell(cmd), { calls: [["later"]], incomplete: true });
});

test("a fatal if condition precludes both branches", () => {
  assert.deepEqual(
    auditShell('set -u; if echo "$1"; then catch then; else catch else; fi; catch later').calls,
    [],
  );
});

test("a failed here-document in the child does not terminate the caller", () => {
  assert.deepEqual(auditShell("set -u; catch skipped <<EOF\n$1\nEOF\ncatch parent").calls, [["parent"]]);
});

test("argument expansion precedes failure in a command assignment", () => {
  assert.deepEqual(auditShell('set -u; x="$1" echo "$(catch before)"; catch after').calls, [["before"]]);
});

test("a failed input redirect prevents the return builtin from running", () => {
  assert.deepEqual(auditShell("f() { return 0 <&bad; catch after; }; f").calls, [["after"]]);
});

test("local dash restores shell options on function exit", () => {
  assert.deepEqual(auditShell('f() { local -; set -u; }; f; echo "$1"; catch after').calls, [["after"]]);
});

test("a dynamic indirect array reference still requires its closing bracket", () => {
  assert.deepEqual(auditShell("set -- 'ref[$(echo 0)'; echo \"${!1}\"; catch after").calls, []);
});

test("the command receiving the redirect determines which shell fails", () => {
  for (const command of ["head", '"head"', "/bin/cat", "env cat"])
    assert.deepEqual(
      auditShell("cat() { :; }; set -u; " + command + " <<EOF\n$1\nEOF\ncatch after").calls,
      [["after"]],
      command,
    );
  for (const command of ["cat", "'cat'", "echo"])
    assert.deepEqual(
      auditShell("cat() { :; }; set -u; " + command + " <<EOF\n$1\nEOF\ncatch after").calls,
      [],
      command,
    );
});
test("local options of a subshell never restore options in its parent", () => {
  assert.deepEqual(auditShell('f() { (local -); set -u; }; f; echo "$1"; catch after').calls, []);
});
test("invalid output duplication prevents return", () => {
  assert.deepEqual(auditShell("f() { return 0 2>&bad; catch after; }; f").calls, [["after"]]);
});
test("input redirects use the command operand rules for partially quoted wildcards", () => {
  const audit = auditTool("cat < 'library/[draft]'/*.md");
  for (const patterns of [audit.patterns, auditTool("cat 'library/[draft]'/*.md").patterns]) {
    assert(matchesPath("library/[draft]/a.md", [...patterns][0]));
    assert(!matchesPath("library/d/a.md", [...patterns][0]));
  }
});

test("quoted directory names in wildcards stay literal", () => {
  for (const dir of ["{a,b}", "@(a|b)"]) {
    const audit = auditTool("cat 'library/" + dir + "'/*.md");
    assert(matchesPath("library/" + dir + "/file.md", [...audit.patterns][0]));
    assert(!matchesPath("library/a/file.md", [...audit.patterns][0]));
  }
});
test("predicate diagnostics are possible only for invalid numeric operands", () => {
  for (const predicate of ["[ 2 -gt 1 ]", "test -S sock", "test 1 -eq 1"])
    assert(auditTool(predicate + " && cat SKILL.md").uniqueSource, predicate);
  assert(!auditTool("test bad -eq 1; cat SKILL.md").uniqueSource);
});
test("a changed HOME invalidates wildcard arguments and redirects", () => {
  for (const cmd of ["cat ", "cat < "]) {
    const audit = auditTool("HOME=/other; " + cmd + "~/.codex/skills/catch/*.md");
    assert.equal(audit.patterns.size + audit.attempts.size, 0);
    assert(audit.incomplete);
  }
});
test("Bash command bypasses functions for redirect expansion", () => {
  for (const cmd of ["command head", "command -p -- head", "command command head", "command /bin/cat"])
    assert.deepEqual(
      auditShell("head() { :; }; set -u; " + cmd + " <<EOF\n$1\nEOF\ncatch after").calls,
      [["after"]],
      cmd,
    );
  for (const cmd of ["command echo", "command -v head", "command() { :; }; command head"])
    assert.deepEqual(auditShell("set -u; " + cmd + " <<EOF\n$1\nEOF\ncatch after").calls, [], cmd);
});
test("a quoted file descriptor is checked after quote removal", () => {
  for (const fd of ['"bad"', "'bad'"])
    assert.deepEqual(auditShell("f() { return 0 <&" + fd + "; catch after; }; f").calls, [["after"]]);
  assert.deepEqual(auditShell('f() { return 0 <&"0"; catch after; }; f').calls, []);
});

test("zsh print applies redirects in the calling shell", () => {
  assert.deepEqual(auditShell("zsh -uc 'print <<EOF\n$1\nEOF\ncatch after'").calls, []);
});

test("a known quoted directory can precede an unquoted wildcard", () => {
  for (const arg of ['"$1"/*.md', '< "$1"/*.md']) {
    const audit = auditTool("f() { cat " + arg + "; }; f ../home/.codex/skills/catch");
    assert.deepEqual([...audit.patterns], ["../home/.codex/skills/catch/*.md"]);
  }
});
test("closing a descriptor before duplicating it prevents a return", () => {
  for (const redirections of ["3<&- <&3", "4>&- 2>&4", "0<&- <&0"])
    assert.deepEqual(auditShell("f() { return 0 " + redirections + "; catch after; }; f").calls, [["after"]]);
  assert.deepEqual(auditShell("f() { return 0 3<&- 3<&0 <&3; catch after; }; f").calls, []);
});

test("home-relative wildcard segments honor known parameters and the current HOME", () => {
  const command = 'f() { cat ~/.codex/skills/"$1"/*.md; }; f catch';
  assert.deepEqual([...auditTool(command).patterns], ["../home/.codex/skills/catch/*.md"]);
  assert.equal(auditTool("HOME=/other; " + command).patterns.size, 0);
});
test("a combined output redirect reopens stderr before duplication", () => {
  assert.deepEqual(auditShell("f() { return 0 2>&- >&file 1>&2; catch after; }; f").calls, []);
});

test("tilde expands only at the unquoted start of a word", () => {
  const file = ".codex/skills/catch/SKILL.md";
  for (const cmd of ["cat ", "cat < "]) {
    for (const literal of ['"~/' + file + '"', "'~'/" + file, "\\~/" + file])
      assert.deepEqual([...auditTool(cmd + literal).paths], ["~/" + file]);
    assert.deepEqual([...auditTool(cmd + "~/" + file).paths], ["../home/" + file]);
  }
  assert.deepEqual([...auditTool('f() { cat "$1"; }; f "~/' + file + '"').paths], ["~/" + file]);
  assert.deepEqual([...auditTool('f() { cat "$1"; }; f ~/' + file).paths], ["../home/" + file]);
});
test("an empty file redirection prevents return but an empty here-string does not", () => {
  for (const op of ["<", ">", "2>>", ">&"])
    assert.deepEqual(auditShell("f() { return 0 " + op + ' ""; catch after; }; f').calls, [["after"]], op);
  assert.deepEqual(auditShell('f() { return 0 <<< ""; catch after; }; f').calls, []);
});

test("home wildcards stay relative to work even under a literal bracket directory", () => {
  for (const arg of ["~/.codex/skills/*/SKILL.md", '"$HOME"/.codex/skills/*/SKILL.md']) {
    const audit = auditTool("cat " + arg, "/tmp/run[1]/work");
    assert(matchesPath("../home/.codex/skills/catch/SKILL.md", [...audit.patterns][0]));
  }
});
test("cd treats a quoted tilde as a directory name", () => {
  assert.deepEqual([...auditTool('cd "~"; cat a.md').paths], ["~/a.md"]);
});
test("a failed return redirect honors errexit except in tested commands", () => {
  const fn = 'f() { return 0 > ""; catch after; }; ';
  for (const cmd of ["bash -ec '" + fn + "f'", "set -e; " + fn + "f", "set -o errexit; " + fn + "f"])
    assert.deepEqual(auditShell(cmd).calls, [], cmd);
  for (const suffix of ["f || true", "if f; then :; fi", "set +e; f", "! f", "f && :"])
    assert.deepEqual(auditShell("set -e; " + fn + suffix).calls, [["after"]], suffix);
});

test("env options and their values are separate from the executable", () => {
  for (const prefix of [
    "/usr/bin/env -i",
    "env -u LANG",
    "env -uLANG --",
    "env --ignore-environment LC_ALL=C",
    "env --unset=HOME",
    "env --",
  ]) {
    assert.deepEqual(
      auditShell(`${prefix} /trial/bin/catch -h`),
      { calls: [["-h"]], incomplete: false },
      prefix,
    );
  }
  for (const cmd of ["env -u catch echo hi", "env -u catch", "env --help catch -h", "env -i LC_ALL=catch"]) {
    assert.deepEqual(auditShell(cmd), { calls: [], incomplete: false }, cmd);
  }
  assert.deepEqual(auditShell("/usr/bin/env -S 'catch -h'"), { calls: [], incomplete: true });
});
