import { describe, expect, it } from "vitest";

import {
  capabilityDetail,
  capabilityProblem,
  errorDetail,
  errorMessage,
  failureSentence,
  knownErrorMessage,
  syncFailureText,
  unreadText,
  type ChatCapability,
} from "../src/api";
import { pluginFailure } from "../src/api/plugin-errors";

// The shell sends codes with their facts; these sentences are what the user reads for them.
describe("what the shell reports as codes", () => {
  const unread = {
    path: "/Users/dev/.codex/sessions",
    agent: "codex",
    agents: ["codex"],
    problem: { code: "system" as const, detail: "Permission denied (os error 13)" },
    count: 1,
    quarantined: false,
    retried: true,
  };

  it("names the first unreadable file, how many failed and what helps, in each language", () => {
    expect(unreadText(unread, "zh")).toBe(
      "无法读取 /Users/dev/.codex/sessions（codex）。" +
        "请检查 Catch 能否读取这些位置，Catch 会在下次同步时重试。",
    );
    expect(unreadText({ ...unread, count: 3, quarantined: true, retried: false }, "zh")).toBe(
      "无法读取 /Users/dev/.codex/sessions（codex）（共 3 处读取失败）。" +
        "部分文件已隔离。修复文件或更新 Catch 后，点击重试或重新扫描。",
    );
    expect(unreadText({ ...unread, quarantined: true }, "zh")).toBe(
      "无法读取 /Users/dev/.codex/sessions（codex）。" +
        "部分文件已隔离。修复文件或更新 Catch 后，点击重试或重新扫描。" +
        "请检查 Catch 能否读取这些位置，Catch 会在下次同步时重试。",
    );
    expect(unreadText({ ...unread, count: 3, quarantined: true }, "en")).toBe(
      "Couldn’t read /Users/dev/.codex/sessions (codex) (3 reads failed)." +
        " Some files were isolated. Fix them or update Catch, then retry or rescan." +
        " Check that Catch can read these locations; Catch tries again at the next sync.",
    );
    const rejected = { kind: "sources_unread", unread };
    expect(errorMessage(rejected, "zh")).not.toContain("os error");
    expect(errorDetail(rejected)).toBe("Permission denied (os error 13)");
  });

  it("says why Catch set the first file aside from its code, with no system words behind it", () => {
    const isolated = {
      ...unread,
      problem: { code: "isolated" as const, reason: "parser_panic" as const },
      quarantined: true,
      retried: false,
    };
    expect(unreadText(isolated, "zh")).toBe(
      "无法读取 /Users/dev/.codex/sessions（codex）：解析时出错。" +
        "部分文件已隔离。修复文件或更新 Catch 后，点击重试或重新扫描。",
    );
    expect(unreadText(isolated, "en")).toBe(
      "Couldn’t read /Users/dev/.codex/sessions (codex): parsing failed." +
        " Some files were isolated. Fix them or update Catch, then retry or rescan.",
    );
    expect(errorDetail({ kind: "sources_unread", unread: isolated })).toBeNull();
  });

  it("words refusals and shutdown codes, keeping system text out of the sentence", () => {
    const busy = { kind: "write_refused", reason: { code: "writer_busy" } };
    expect(errorMessage(busy, "zh")).toBe("catch sync 正在写入数据，等它结束后再改。");
    expect(errorMessage(busy, "en")).toBe("catch sync is writing data. Make the change once it’s done.");
    const paused = { kind: "write_refused", reason: { code: "sync_paused" } };
    expect(errorMessage(paused, "zh")).toBe(
      "Catch 的同步已暂停，这次修改没有写入。点重试重新开始同步后再改。",
    );
    const blocked = {
      kind: "write_refused",
      reason: {
        code: "store_failed",
        reason: { code: "store", reason: { code: "system", detail: "disk full" } },
      },
    };
    expect(errorMessage(blocked, "zh")).toBe(
      "Catch 打不开自己的数据，改不了：Catch 读写自己的数据时出错。请重试；如果一直出错，请重新打开 Catch。",
    );
    const exit = { kind: "shutdown", reason: "unconfirmed" };
    expect(errorMessage(exit, "zh")).toBe(
      "未能确认后台已退出，尚未安装更新。请稍后重试安装；若仍失败，请退出并重新打开 Catch。",
    );
    expect(errorMessage(exit, "en")).toBe(
      "Couldn’t confirm that the background work exited, so the update hasn’t been installed. Try installing again shortly; if it still fails, quit and reopen Catch.",
    );
    expect(errorMessage({ kind: "no_recovery" }, "zh")).toBe("现在没有可以进行的修复或回退。");
    const failed = { kind: "failed", message: "database is locked", retryable: true };
    expect(errorMessage(failed, "zh")).toBe("这次操作未能完成。请重试。");
    expect(errorMessage(failed, "en")).toBe("The action couldn’t finish. Try again.");
    expect(errorMessage({ kind: "chat_json", detail: "expected value at line 1" }, "zh")).toBe(
      "这次操作未能完成。请重试。",
    );
    expect(errorMessage(new Error("EACCES: permission denied"), "zh")).toBe("这次操作未能完成。请重试。");
    // A bare string is the UI's own wording.
    expect(errorMessage("无法保存。", "zh")).toBe("无法保存。");
  });
});

describe("IPC error wording", () => {
  it("gives the same localized advice for sync and command failures", () => {
    const reason = { code: "newer_schema", path: "data/settings.db", migration: "future" } as const;
    const command = { kind: "store", reason, retryable: false };
    const chinese = errorMessage(command, "zh");
    expect(chinese).toContain("请更新 Catch 后再打开");
    expect(chinese).toContain("data/settings.db");
    expect(chinese).toContain("future");
    expect(syncFailureText({ code: "store", reason }, "zh")).toBe(chinese);
    expect(errorMessage(command, "en")).toContain("Update Catch and open it again");
  });

  it("says another process is writing when SQLite found the data busy, with what to do", () => {
    const command = { kind: "store", reason: { code: "busy" }, retryable: true } as const;
    expect(errorMessage(command, "zh")).toBe(
      "Catch 的数据正在被另一个进程写入（Catch 或 catch sync）。稍等片刻再试。",
    );
    expect(errorMessage(command, "en")).toBe(
      "Another process (Catch or catch sync) is writing Catch’s data. Try again in a moment.",
    );
  });

  it("says the disk holding Catch's data is full and to free space, keeping SQLite's words for 「详情」", () => {
    const reason = { code: "disk_full", detail: "Error code 13: database or disk is full" } as const;
    const command = { kind: "store", reason, retryable: true } as const;
    expect(errorMessage(command, "zh")).toBe("存放 Catch 数据的磁盘已满。请腾出一些空间后重试。");
    expect(errorMessage(command, "en")).toBe(
      "The disk that holds Catch’s data is full. Free up some space, then try again.",
    );
    expect(errorDetail(command)).toBe("Error code 13: database or disk is full");
    expect(syncFailureText({ code: "store", reason }, "zh")).toBe(errorMessage(command, "zh"));
  });

  it("words system and corrupt storage failures, and formats structured or unexpected rejections", () => {
    expect(errorMessage({ kind: "store", reason: { code: "system", detail: "disk I/O error" } }, "zh")).toBe(
      "Catch 读写自己的数据时出错。请重试；如果一直出错，请重新打开 Catch。",
    );
    expect(errorMessage({ kind: "store", reason: { code: "corrupt", detail: "malformed" } }, "zh")).toBe(
      "Catch 无法读取保存的数据。请重试；如果一直出错，请重新打开 Catch。",
    );
    expect(errorMessage({ kind: "store", reason: { code: "system", detail: "disk I/O error" } }, "en")).toBe(
      "Catch hit an error reading or writing its data. Try again; if it keeps failing, reopen Catch.",
    );
    expect(errorMessage({ kind: "no_data_yet" }, "zh")).toContain("等同步完成");
    expect(errorMessage({ kind: "store" }, "zh")).toBe("这次操作未能完成。请重试。");
    expect(errorMessage({ kind: "unknown" }, "en")).toBe("The action couldn’t finish. Try again.");
  });
});

it("localizes the folders missing from a chosen agent directory", () => {
  const error = {
    kind: "source_directory",
    reason: { code: "missing_sessions", agent: "Agent", folders: ["sessions"] },
  };
  expect(errorMessage(error, "zh")).toBe("请选择包含 sessions 的 Agent 配置目录。");
  expect(errorMessage(error, "en")).toBe("Choose the Agent configuration directory containing sessions.");
});

it("localizes chat recovery advice, keeping the adapter diagnostic out of the sentence", () => {
  const failure = { kind: "chat_issue", reason: { code: "request_failed", detail: "adapter returned 429" } };
  expect(errorMessage(failure, "zh")).toBe(
    "Agent 已结束请求。请先查看历史记录确认消息是否已发送，再决定是否重试。",
  );
  expect(errorMessage(failure, "en")).not.toContain("adapter returned 429");
  expect(errorMessage({ kind: "chat_issue", reason: { code: "cancellation_timed_out" } }, "zh")).toContain(
    "Agent 未确认取消",
  );
});

it("explains that a versioned detail read must wait for updated messages", () => {
  expect(errorMessage({ kind: "chat_detail_changed" }, "zh")).toBe("输出已更新，请待消息刷新后重试。");
  expect(errorMessage({ kind: "chat_detail_changed" }, "en")).toBe(
    "Output changed. Wait for the messages to refresh, then retry.",
  );
});

it("localizes an engine decision wherever it is reported", () => {
  const reason = { code: "unknown_session", agent: "agent", session_id: "s1" } as const;
  expect(errorMessage({ kind: "engine", reason }, "zh")).toBe("找不到 agent 的会话 s1。");
  expect(syncFailureText({ code: "engine", reason }, "zh")).toBe("找不到 agent 的会话 s1。");
});

it("localizes the same setup problem in an IPC rejection and in agent capabilities", () => {
  const reason = { code: "old_cli", agent: "Agent", version: "1.0.0", minimum: "2.0.0" } as const;
  const capability = {
    agent: "agent",
    available: false,
    reason: null,
    setup_issue: "old_cli",
    setup_failure: reason,
    shutdown: null,
  } as const;
  expect(errorMessage({ kind: "chat_setup", reason }, "zh")).toContain("请更新到 2.0.0");
  expect(capabilityProblem(capability, "zh")).toBe(errorMessage({ kind: "chat_setup", reason }, "zh"));
});

it.each([
  {
    problem: "not_executable",
    zh: "这个 CLI 文件无法执行。请检查文件权限，或按原安装方式修复后重试。",
    en: "This CLI file cannot be executed. Check its permissions, or repair it using the original installation method, then try again.",
  },
  {
    problem: "broken_launcher",
    zh: "这个 CLI 的启动文件指向了缺失或损坏的文件。请按原安装方式修复或重新安装这个 CLI 后重试。",
    en: "This CLI launcher points to a missing or damaged file. Repair or reinstall this CLI using the original installation method, then try again.",
  },
  {
    problem: "missing_runtime",
    zh: "这个 CLI 缺少运行所需的 Node.js。请为它安装 Node.js，或按原安装方式修复后重试。",
    en: "This CLI needs a Node.js runtime that could not be found. Install Node.js for this CLI, or repair it using the original installation method, then try again.",
  },
] as const)("localizes CLI launch $problem in both error entries, keeping the path in details", (sample) => {
  const path = "/test/bin/selected-cli";
  const reason = { code: "cli_launch", path, problem: sample.problem } as const;
  const command = { kind: "chat_setup", reason } as const;
  const capability: ChatCapability = {
    agent: "agent",
    available: false,
    reason: null,
    setup_issue: null,
    setup_failure: reason,
    shutdown: null,
  };
  for (const locale of ["zh", "en"] as const) {
    expect(errorMessage(command, locale)).toBe(sample[locale]);
    expect(capabilityProblem(capability, locale)).toBe(sample[locale]);
    expect(errorDetail(command, locale)).toBe(path);
    expect(capabilityDetail(capability)).toBe(path);
  }
});

it("localizes CLI verification in both error entries and preserves its diagnostic detail", () => {
  const detail = "DesktopDiagnostic { target: Native, stage: SignatureValidation, os_status: Some(-67061) }";
  const reason = { code: "cli_verification", detail } as const;
  const command = { kind: "chat_setup", reason } as const;
  const capability: ChatCapability = {
    agent: "agent",
    available: false,
    reason: null,
    setup_issue: null,
    setup_failure: reason,
    shutdown: null,
  };
  const text = {
    zh: "无法验证这个 CLI 的签名或位置。请检查安装状态后重试。",
    en: "This CLI’s signature or location could not be verified. Check its installation and try again.",
  };
  for (const locale of ["zh", "en"] as const) {
    expect(errorMessage(command, locale)).toBe(text[locale]);
    expect(capabilityProblem(capability, locale)).toBe(text[locale]);
    expect(errorDetail(command, locale)).toBe(detail);
    expect(capabilityDetail(capability)).toBe(detail);
  }
});

it("sends a missing bundled adapter to reinstalling and a missing override to the variable", () => {
  const bundled = { code: "missing_adapter", adapter: "codex-acp" } as const;
  const override = {
    code: "missing_adapter_override",
    override_variable: "CATCH_CODEX_ACP_PATH",
    path: "/opt/codex-acp",
  } as const;
  for (const locale of ["zh", "en"] as const) {
    const missing = errorMessage({ kind: "chat_setup", reason: bundled }, locale);
    expect(missing).toContain("codex-acp");
    expect(missing).toMatch(/重新安装 Catch|Reinstall Catch/);
    expect(missing).not.toContain("CATCH_CODEX_ACP_PATH");
    const overridden = errorMessage({ kind: "chat_setup", reason: override }, locale);
    expect(overridden).toContain("CATCH_CODEX_ACP_PATH");
    expect(overridden).toContain("/opt/codex-acp");
    expect(overridden).not.toMatch(/重新安装|Reinstall/);
  }
});

it("gives fixed sentences for update, Git, file and launcher failures", () => {
  expect(errorMessage({ kind: "update_check_failed", detail: "dns error" }, "zh")).toBe(
    "没能检查更新。请检查网络后再试。",
  );
  expect(errorMessage({ kind: "chat_git_exited", detail: "fatal: not a git repository" }, "zh")).toBe(
    "Git 命令没有成功。请重试。",
  );
  expect(errorMessage({ kind: "chat_git_io", detail: "No such file or directory" }, "zh")).toBe(
    "无法运行 Git。请确认已安装 Git 后再试。",
  );
  expect(errorMessage({ kind: "file_io", path: "/tmp/a.txt", detail: "Permission denied" }, "zh")).toBe(
    "无法读写 /tmp/a.txt。请检查它是否存在、能否访问后再试。",
  );
  expect(
    errorMessage(
      { kind: "launcher_exited", program: "open", status: "exit status: 1", stderr: "boom" },
      "zh",
    ),
  ).toBe("open 异常退出（exit status: 1）。");
});

describe("the failing system's own words, for 「详情」", () => {
  it("returns the raw text behind a rejection as it came", () => {
    expect(errorDetail({ kind: "failed", message: "database is locked", retryable: true })).toBe(
      "database is locked",
    );
    expect(errorDetail({ kind: "store", reason: { code: "system", detail: "disk I/O error" } })).toBe(
      "disk I/O error",
    );
    expect(
      errorDetail({
        kind: "sync_failed",
        reason: { code: "store", reason: { code: "system", detail: "disk full" } },
      }),
    ).toBe("disk full");
    expect(
      errorDetail({
        kind: "write_refused",
        reason: {
          code: "store_failed",
          reason: { code: "store", reason: { code: "system", detail: "disk full" } },
        },
      }),
    ).toBe("disk full");
    expect(errorDetail({ kind: "shutdown", reason: "unconfirmed" })).toBe("BACKEND_EXIT_UNCONFIRMED");
    expect(
      errorDetail({ kind: "chat_issue", reason: { code: "request_failed", detail: "adapter returned 429" } }),
    ).toBe("adapter returned 429");
    expect(errorDetail(new Error("x"))).toBe("x");
  });

  it("has nothing when the reason says all there is", () => {
    expect(errorDetail({ kind: "no_data_yet" })).toBeNull();
    expect(errorDetail("无法保存。")).toBeNull();
  });

  it("keeps the system's words of file reads, folder reads and CLI checks out of the sentence", () => {
    const file = { kind: "chat_reference", reason: { code: "read_failed", detail: "EACCES" } } as const;
    const folder = {
      kind: "source_directory",
      reason: { code: "unreadable", path: "/Users/dev/.codex", detail: "Permission denied (os error 13)" },
    } as const;
    const cli = {
      kind: "chat_setup",
      reason: { code: "version_check", agent: "Codex", detail: "spawn ENOENT" },
    } as const;
    expect(errorMessage(file, "zh")).not.toContain("EACCES");
    expect(errorDetail(file)).toBe("EACCES");
    expect(errorMessage(folder, "zh")).toBe("无法读取 /Users/dev/.codex。请检查这个目录能否访问后再试。");
    expect(errorDetail(folder)).toBe("Permission denied (os error 13)");
    expect(errorMessage(cli, "zh")).not.toContain("ENOENT");
    expect(errorDetail(cli)).toBe("spawn ENOENT");
    const capability = { available: false, setup_failure: cli.reason } as never;
    expect(capabilityProblem(capability, "zh")).toBe(errorMessage(cli, "zh"));
    expect(capabilityDetail(capability)).toBe("spawn ENOENT");
    const uncoded = { available: false, reason: "invalid launch configuration" } as never;
    expect(capabilityProblem(uncoded, "zh")).toBe(
      "现在没法用这个 Agent 对话。请重试；如果还是不行，重新打开 Catch。",
    );
    expect(capabilityDetail(uncoded)).toBe("invalid launch configuration");
  });

  it("says what failed with Catch's reason, or asks for another try instead of nesting the generic one", () => {
    const busy = { kind: "write_refused", reason: { code: "writer_busy" } };
    expect(failureSentence("没能保存", busy, "zh")).toBe(
      "没能保存：catch sync 正在写入数据，等它结束后再改。",
    );
    expect(failureSentence("没能保存", { kind: "failed", message: "disk full" }, "zh")).toBe(
      "没能保存。请重试。",
    );
    expect(failureSentence("Couldn't save", new Error("boom"), "en")).toBe("Couldn't save. Try again.");
  });

  it("has no words of its own for errors Catch cannot name", () => {
    expect(knownErrorMessage({ kind: "diagnostic", message: "Connection closed" }, "zh")).toBeNull();
    for (const generic of [
      { kind: "failed", message: "disk full", retryable: true },
      { kind: "chat_json", detail: "expected value" },
      { kind: "chat_path", detail: "not utf-8" },
    ]) {
      expect(knownErrorMessage(generic, "zh")).toBeNull();
      expect(errorMessage(generic, "zh")).toBe("这次操作未能完成。请重试。");
    }
    expect(
      knownErrorMessage({ kind: "chat_issue", reason: { code: "request_failed", detail: "429" } }, "zh"),
    ).toBe("Agent 已结束请求。请先查看历史记录确认消息是否已发送，再决定是否重试。");
  });

  it("takes a plugin's bare string rejection for system text, not the UI's words", async () => {
    const failure = await pluginFailure("Clipboard is locked by another app").catch(
      (error: unknown) => error,
    );
    expect(errorMessage(failure, "zh")).toBe("这次操作未能完成。请重试。");
    expect(errorDetail(failure)).toBe("Clipboard is locked by another app");
  });
});

it("explains the exact ACP path boundary and recovery in both languages", () => {
  const fields = ["cli", "search_path", "configuration", "adapter_script"] as const;
  const expected = {
    cli: { zh: "请将 CLI 移到", en: "Move the CLI" },
    search_path: { zh: "请改正这些路径后重启", en: "Correct those paths" },
    configuration: { zh: "请改用名称可正常显示的配置目录", en: "Choose a configuration directory" },
    adapter_script: { zh: "请将 Catch 移到", en: "Move Catch" },
  };
  for (const field of fields) {
    const reason = { code: "path_encoding", field } as const;
    const capability = {
      agent: "agent",
      available: false,
      reason: null,
      setup_issue: null,
      setup_failure: reason,
      shutdown: null,
    } as const;
    for (const locale of ["zh", "en"] as const) {
      const message = errorMessage({ kind: "chat_setup", reason }, locale);
      expect(message).toContain(expected[field][locale]);
      expect(capabilityProblem(capability, locale)).toBe(message);
    }
  }
});
