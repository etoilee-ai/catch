import { spawn } from "node:child_process";
import { cp, mkdir, mkdtemp, readdir, writeFile } from "node:fs/promises";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { fakeModel, type Script } from "./fake-model.ts";
import { desktopTurn } from "./desktop.ts";
import { recordAcp } from "./acp-record.ts";

type Env = Record<string, string>;

/** What a recorded session must show once Catch reads it (`check_agent_format`). */
type Expected = {
  version: string;
  session: string;
  /** In order; `null` is a prompt of images alone, which has no words. */
  prompts: (string | null)[];
  replies: string[];
  writes: string[];
  sidechains: number;
  /** The official Claude reader shows only the turns after a compaction (`claude-reference.ts`). */
  beforeCompaction?: { prompts: number; replies: number };
};

// Two different 1×1 PNGs. An image sent alone is the only mark of its turn, so the image a tool
// reads must differ from it.
const promptImage =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR42mP4z8AAAAMBAQD3A0FDAAAAAElFTkSuQmCC";
const readImage =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR42mNgYPgPAAEDAQA2dBFAAAAAAElFTkSuQmCC";
const imageReply = "CATCH_FORMAT_REPLY_IMAGE";

async function run(program: string, args: string[], cwd: string, env: Env, input = "") {
  const child = spawn(program, args, { cwd, env, stdio: ["pipe", "pipe", "pipe"], detached: true });
  let stdout = "";
  let stderr = "";
  let timedOut = false;
  const terminate = () => {
    try {
      if (child.pid) process.kill(-child.pid, "SIGKILL");
    } catch {}
  };
  const timeout = setTimeout(() => {
    timedOut = true;
    terminate();
  }, 45_000);
  child.stdin.end(input);
  child.stdout.on("data", (chunk) => {
    stdout += chunk;
    if (stdout.length > 1024 * 1024) terminate();
  });
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
    if (stderr.length > 1024 * 1024) terminate();
  });
  const code = await new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", resolve);
  }).finally(() => clearTimeout(timeout));
  if (timedOut || code !== 0)
    throw new Error(
      `${program} ${args[0]} failed (${timedOut ? "timeout" : code}): ${stderr.slice(-4000)} ${stdout.slice(-1000)}`,
    );
  return stdout.trim();
}

/** Runs the scripted turns against a fresh local model and fails on any unscripted request. */
async function withModel<T>(script: Script, turns: (url: string) => Promise<T>) {
  const model = await fakeModel(script);
  try {
    const result = await turns(model.url);
    model.verify();
    return result;
  } finally {
    await model.close();
  }
}

const reply = (marker: string) => marker.replace("CATCH_FORMAT_", "CATCH_FORMAT_REPLY_");

/** One stream-json user message. A host relaying what a person typed must say so (SDK `origin`). */
function sdkMessage(content: unknown, typedByPerson: boolean) {
  const origin = typedByPerson ? { origin: { kind: "human" } } : {};
  return JSON.stringify({ type: "user", message: { role: "user", content }, ...origin }) + "\n";
}
const sdkText = (text: string, typedByPerson = true) => sdkMessage([{ type: "text", text }], typedByPerson);

/**
 * One Claude Code session resumed through the entry points and features whose records Catch reads:
 * permission modes and a budget, file writes and a write that fails, the SDK's stream-json entry,
 * input queued while a turn runs, an image prompt and an image a tool read, a sub-agent and a
 * compaction followed by another turn.
 */
async function recordClaude(project: string, env: Env): Promise<Expected> {
  const note = join(project, "catch-claude-note.txt");
  const picture = join(project, "catch-claude-read.png");
  await writeFile(picture, Buffer.from(readImage, "base64"));
  const script: Script = {
    CATCH_FORMAT_FIRST: [{ text: reply("CATCH_FORMAT_FIRST") }],
    CATCH_FORMAT_WRITE: [
      { tool: "Write", input: { file_path: note, content: "catch format test\n" } },
      // The note is a file, so nothing can be written beneath it: the tool reports an error.
      { tool: "Write", input: { file_path: join(note, "blocked.txt"), content: "never written\n" } },
      { text: reply("CATCH_FORMAT_WRITE") },
    ],
    CATCH_FORMAT_STREAM: [{ text: reply("CATCH_FORMAT_STREAM") }],
    // The queued input reaches the model with the tool's result, so the turn ends with its reply.
    CATCH_FORMAT_BUSY: [{ tool: "Read", input: { file_path: note } }],
    CATCH_FORMAT_QUEUED: [{ text: reply("CATCH_FORMAT_QUEUED") }],
    [promptImage]: [{ tool: "Read", input: { file_path: picture } }, { text: imageReply }],
    CATCH_FORMAT_AGENT: [
      {
        tool: "Agent",
        input: {
          description: "Catch format sub-agent",
          prompt: "CATCH_FORMAT_SUBAGENT",
          subagent_type: "general-purpose",
          // A background agent answers in a later notification turn, whose order is not fixed.
          run_in_background: false,
        },
      },
      { text: reply("CATCH_FORMAT_AGENT") },
    ],
    CATCH_FORMAT_SUBAGENT: [{ text: reply("CATCH_FORMAT_SUBAGENT") }],
    CATCH_FORMAT_COMPACT: [{ text: "<summary>CATCH_FORMAT_SUMMARY</summary>" }],
    CATCH_FORMAT_LAST: [{ text: reply("CATCH_FORMAT_LAST") }],
  };
  // A turn without a reply is the compaction: the model's answer becomes the summary the next
  // turn starts from.
  const turns: { args: string[]; prompt?: string; stdin?: string; reply?: string }[] = [
    { prompt: "CATCH_FORMAT_FIRST", args: [], reply: reply("CATCH_FORMAT_FIRST") },
    {
      prompt: "CATCH_FORMAT_WRITE",
      args: ["--tools", "Write", "--permission-mode", "acceptEdits", "--max-budget-usd", "5"],
      reply: reply("CATCH_FORMAT_WRITE"),
    },
    // A host that does not say who wrote the message.
    { stdin: sdkText("CATCH_FORMAT_STREAM", false), args: [], reply: reply("CATCH_FORMAT_STREAM") },
    // Claude Code runs one message per turn. The second waits in its queue and joins the running
    // turn after the tool call, which writes it as queued input rather than as a turn of its own.
    {
      stdin: sdkText("CATCH_FORMAT_BUSY") + sdkText("CATCH_FORMAT_QUEUED"),
      args: ["--tools", "Read"],
      reply: reply("CATCH_FORMAT_QUEUED"),
    },
    {
      stdin: sdkMessage(
        [{ type: "image", source: { type: "base64", media_type: "image/png", data: promptImage } }],
        true,
      ),
      args: ["--tools", "Read"],
      reply: imageReply,
    },
    {
      prompt: "CATCH_FORMAT_AGENT",
      args: ["--tools", "Agent", "--permission-mode", "bypassPermissions"],
      reply: reply("CATCH_FORMAT_AGENT"),
    },
    { prompt: "/compact CATCH_FORMAT_COMPACT", args: [] },
    { prompt: "CATCH_FORMAT_LAST", args: [], reply: reply("CATCH_FORMAT_LAST") },
  ];
  const version = (await run("claude", ["--version"], project, env)).split(" ")[0]!;
  const session = await withModel(script, async (url) => {
    const local = { ...env, ANTHROPIC_BASE_URL: url };
    let resumed: string | undefined;
    for (const turn of turns) {
      const args = [
        "--model",
        "catch-format",
        "--strict-mcp-config",
        "--mcp-config",
        '{"mcpServers":{}}',
        "--setting-sources",
        "",
        "--max-turns",
        "3",
        ...(turn.args.includes("--tools") ? [] : ["--tools", ""]),
        ...turn.args,
        ...(resumed ? ["--resume", resumed] : []),
      ];
      const output = turn.stdin
        ? await run(
            "claude",
            ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", ...args],
            project,
            { ...local, CLAUDE_CODE_ENTRYPOINT: "sdk-ts" },
            turn.stdin,
          )
        : await run("claude", ["-p", turn.prompt!, "--output-format", "json", ...args], project, local);
      const result = JSON.parse(output.split("\n").at(-1)!);
      const name = turn.prompt ?? `the stream-json turn for ${turn.reply}`;
      if (result.is_error || (turn.reply && result.result !== turn.reply) || !result.session_id)
        throw new Error(`Claude answered ${name} with ${JSON.stringify(result).slice(0, 300)}`);
      if (resumed && result.session_id !== resumed)
        throw new Error(`Claude resumed ${name} in another session`);
      resumed = result.session_id;
    }
    return resumed!;
  });
  const prompts = [
    "CATCH_FORMAT_FIRST",
    "CATCH_FORMAT_WRITE",
    "CATCH_FORMAT_STREAM",
    "CATCH_FORMAT_BUSY",
    "CATCH_FORMAT_QUEUED",
    null,
    "CATCH_FORMAT_AGENT",
  ];
  const replies = [
    ...["CATCH_FORMAT_FIRST", "CATCH_FORMAT_WRITE", "CATCH_FORMAT_STREAM", "CATCH_FORMAT_QUEUED"].map(reply),
    imageReply,
    reply("CATCH_FORMAT_AGENT"),
  ];
  return {
    version,
    session,
    prompts: [...prompts, "/compact CATCH_FORMAT_COMPACT", "CATCH_FORMAT_LAST"],
    replies: [...replies, reply("CATCH_FORMAT_LAST")],
    writes: [note],
    sidechains: 1,
    beforeCompaction: { prompts: prompts.length, replies: replies.length },
  };
}

/**
 * One Codex session resumed for a turn that runs shell commands, one of which fails, and applies a
 * patch, then for a prompt of an image alone.
 */
async function recordCodex(project: string, codex: string, env: Env): Promise<Expected> {
  const script: Script = {
    CATCH_FORMAT_FIRST: [{ text: reply("CATCH_FORMAT_FIRST") }],
    CATCH_FORMAT_TOOLS: [
      { tool: "exec_command", input: { cmd: "echo catch-format" } },
      { tool: "exec_command", input: { cmd: "echo catch-format-failed >&2; exit 3" } },
      {
        tool: "exec_command",
        input: {
          cmd: "apply_patch <<'EOF'\n*** Begin Patch\n*** Add File: catch-codex-note.txt\n+catch format test\n*** End Patch\nEOF\n",
        },
      },
      { text: reply("CATCH_FORMAT_TOOLS") },
    ],
    [promptImage]: [{ text: imageReply }],
  };
  const picture = join(project, "catch-codex-prompt.png");
  await writeFile(picture, Buffer.from(promptImage, "base64"));
  const version = (await run("codex", ["--version"], project, env)).replace("codex-cli ", "");
  const session = await withModel(script, async (url) => {
    await configureCodex(codex, url);
    const first = (
      await run("codex", ["exec", "--json", "--skip-git-repo-check", "CATCH_FORMAT_FIRST"], project, env)
    )
      .split("\n")
      .map((line) => JSON.parse(line));
    const thread = first.find(
      (event: { type: string; thread_id?: string }) => event.type === "thread.started",
    )?.thread_id;
    if (!thread) throw new Error("Codex did not report its session");
    const tools = await run(
      "codex",
      ["exec", "resume", thread, "--json", "--skip-git-repo-check", "CATCH_FORMAT_TOOLS"],
      project,
      env,
    );
    if (!tools.includes(reply("CATCH_FORMAT_TOOLS")))
      throw new Error("Codex resume did not return the scripted reply");
    // An empty prompt sends the attached image alone.
    const image = await run(
      "codex",
      ["exec", "resume", thread, "--json", "--skip-git-repo-check", `--image=${picture}`, ""],
      project,
      env,
    );
    if (!image.includes(imageReply)) throw new Error("Codex did not answer the image prompt");
    return thread as string;
  });
  const prompts = ["CATCH_FORMAT_FIRST", "CATCH_FORMAT_TOOLS"];
  return {
    version,
    session,
    prompts: [...prompts, null],
    replies: [...prompts.map(reply), imageReply],
    writes: [join(project, "catch-codex-note.txt")],
    sidechains: 0,
  };
}

// Codex's own sandbox needs user namespaces Docker denies. The container is the sandbox here.
async function configureCodex(codex: string, url: string) {
  await writeFile(
    join(codex, "config.toml"),
    `model = "catch-format"\nmodel_provider = "catch_format"\nsandbox_mode = "danger-full-access"\napproval_policy = "never"\n[model_providers.catch_format]\nname = "Catch format test"\nbase_url = "${url}/v1"\nwire_api = "responses"\nrequires_openai_auth = false\nsupports_websockets = false\nrequest_max_retries = 0\nstream_max_retries = 0\nstream_idle_timeout_ms = 10000\n`,
  );
}

async function recordDesktop(project: string, home: string, env: Env, version: string): Promise<Expected> {
  const prompt = "CATCH_FORMAT_DESKTOP";
  const answer = reply(prompt);
  await mkdir(home);
  const session = await withModel({ [prompt]: [{ text: answer }] }, async (url) => {
    await configureCodex(home, url);
    return desktopTurn(project, { ...env, CODEX_HOME: home }, prompt);
  });
  await cp(join(home, "sessions"), "/recordings/codex-desktop/sessions", { recursive: true });
  return { version, session, prompts: [prompt], replies: [answer], writes: [], sidechains: 0 };
}

async function record() {
  if (
    Object.values(networkInterfaces())
      .flat()
      .some((address) => address && !address.internal)
  )
    throw new Error("run this recorder in Docker with --network=none");
  if ((await readdir("/recordings")).length) throw new Error("the mounted recording directory must be empty");
  const root = await mkdtemp("/tmp/catch-format-");
  const home = join(root, "home");
  const project = join(root, "project");
  const claude = join(home, ".claude");
  const codex = join(home, ".codex");
  for (const path of [home, project, claude, codex]) await mkdir(path, { recursive: true });
  // Deliberately do not inherit process.env: credentials, proxies and agent settings stay outside.
  const env = {
    PATH: "/usr/local/bin:/usr/bin:/bin",
    HOME: home,
    CODEX_HOME: codex,
    CLAUDE_CONFIG_DIR: claude,
    XDG_CONFIG_HOME: join(home, ".config"),
    XDG_CACHE_HOME: join(home, ".cache"),
    CI: "1",
    TERM: "dumb",
    ANTHROPIC_AUTH_TOKEN: "catch-local-test",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    DISABLE_AUTOUPDATER: "1",
    DISABLE_NON_ESSENTIAL_MODEL_CALLS: "1",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
  };
  const claudeCli = await recordClaude(project, env);
  const cli = await recordCodex(project, codex, env);
  const manifest = {
    codex: cli,
    "codex-desktop": await recordDesktop(project, join(root, "desktop"), env, cli.version),
    "claude-code": claudeCli,
  };
  await mkdir("/recordings/claude-code", { recursive: true });
  await mkdir("/recordings/codex", { recursive: true });
  await cp(join(claude, "projects"), "/recordings/claude-code/projects", { recursive: true });
  await cp(join(codex, "sessions"), "/recordings/codex/sessions", { recursive: true });
  await writeFile("/recordings/manifest.json", JSON.stringify(manifest, null, 2) + "\n");
  await recordAcp(root, env);
  process.stdout.write(JSON.stringify({ stage: "recording", result: "ok", agents: manifest }) + "\n");
}
record().catch((error) => {
  console.error(`RECORDING_FAILED: ${error.message}`);
  process.exitCode = 1;
});
