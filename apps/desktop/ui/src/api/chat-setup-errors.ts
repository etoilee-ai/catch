import type { ChatSetupFailure } from "@catch/bindings";

import { defineMessages, type Locale } from "../lib/i18n";

const messages = defineMessages(
  {
    cli_verification: "无法验证这个 CLI 的签名或位置。请检查安装状态后重试。",
    cli_launch_not_executable: "这个 CLI 文件无法执行。请检查文件权限，或按原安装方式修复后重试。",
    cli_launch_broken_launcher:
      "这个 CLI 的启动文件指向了缺失或损坏的文件。请按原安装方式修复或重新安装这个 CLI 后重试。",
    cli_launch_missing_runtime:
      "这个 CLI 缺少运行所需的 Node.js。请为它安装 Node.js，或按原安装方式修复后重试。",
    path_encoding_cli: "CLI 路径含有无法识别的字符。请将 CLI 移到名称可正常显示的目录，再重新检查。",
    path_encoding_search_path: "PATH 含有无法识别的目录名称。请改正这些路径后重启 Catch。",
    path_encoding_configuration:
      "Agent 配置目录含有无法识别的字符。请改用名称可正常显示的配置目录，再重新检查。",
    path_encoding_adapter_script:
      "Catch 安装路径含有无法识别的字符。请将 Catch 移到名称可正常显示的目录后重启。",
    missing_adapter: (adapter: string) =>
      `找不到 Catch 随附的 ${adapter} 适配器，安装可能不完整。请重新安装 Catch。`,
    missing_adapter_override: (variable: string, path: string) =>
      `${variable} 指向的不是适配器文件：${path}。请改正或删除这个环境变量，然后重启 Catch。`,
    missing_runtime: (agent: string) => `找不到 Catch 随附的 ${agent} 适配器运行环境。请重新安装 Catch。`,
    missing_cli: (program: string, variable: string) =>
      `找不到 ${program}。请安装并登录该 Agent 的命令行工具，或通过 ${variable} 指定可执行文件，然后重启 Catch。`,
    old_cli: (agent: string, version: string, minimum: string) =>
      `${agent} CLI ${version} 版本过旧。请更新到 ${minimum} 或更高版本后再开始对话。`,
    version_check: (agent: string) => `无法检查 ${agent} CLI 的版本。请确认它能在终端里运行后再试。`,
    version_timeout: (agent: string) => `${agent} CLI 未能及时报告版本。请检查安装后重试。`,
    version_exited: (agent: string, status: string) =>
      `检查 ${agent} CLI 版本时，进程异常退出（${status}）。请检查安装。`,
    version_unknown: (agent: string, minimum: string) =>
      `无法识别 ${agent} CLI 的版本。请安装 ${minimum} 或更高版本。`,
  },
  {
    cli_verification:
      "This CLI’s signature or location could not be verified. Check its installation and try again.",
    cli_launch_not_executable:
      "This CLI file cannot be executed. Check its permissions, or repair it using the original installation method, then try again.",
    cli_launch_broken_launcher:
      "This CLI launcher points to a missing or damaged file. Repair or reinstall this CLI using the original installation method, then try again.",
    cli_launch_missing_runtime:
      "This CLI needs a Node.js runtime that could not be found. Install Node.js for this CLI, or repair it using the original installation method, then try again.",
    path_encoding_cli:
      "The CLI path cannot be read by the chat adapter. Move the CLI to a directory with a valid text name, then check again.",
    path_encoding_search_path:
      "PATH contains a directory name the chat adapter cannot read. Correct those paths, then restart Catch.",
    path_encoding_configuration:
      "The agent configuration path cannot be read by the chat adapter. Choose a configuration directory with a valid text name, then check again.",
    path_encoding_adapter_script:
      "The Catch installation path cannot be read by the chat adapter. Move Catch to a directory with a valid text name, then restart it.",
    missing_adapter: (adapter) =>
      `Catch’s bundled ${adapter} adapter is missing, so the installation may be incomplete. Reinstall Catch.`,
    missing_adapter_override: (variable, path) =>
      `${variable} doesn’t point to an adapter file: ${path}. Fix or remove the variable, then restart Catch.`,
    missing_runtime: (agent) => `The bundled ${agent} adapter runtime is missing. Reinstall Catch.`,
    missing_cli: (program, variable) =>
      `Catch couldn’t find ${program}. Install and sign in to the agent’s CLI, or set ${variable} to its executable, then restart Catch.`,
    old_cli: (agent, version, minimum) =>
      `${agent} CLI ${version} is too old for native chat. Update to ${minimum} or newer.`,
    version_check: (agent) =>
      `Couldn’t check the ${agent} CLI version. Make sure it runs in a terminal, then try again.`,
    version_timeout: (agent) =>
      `The ${agent} CLI didn’t report its version in time. Check the installation and try again.`,
    version_exited: (agent, status) =>
      `The ${agent} CLI exited while checking its version (${status}). Check the installation.`,
    version_unknown: (agent, minimum) =>
      `Couldn’t read the ${agent} CLI version. Install version ${minimum} or newer.`,
  },
);

export function chatSetupErrorText(reason: ChatSetupFailure, locale: Locale): string {
  const t = messages[locale];
  switch (reason.code) {
    case "cli_verification":
      return t.cli_verification;
    case "cli_launch":
      return t[`cli_launch_${reason.problem}`];
    case "path_encoding":
      return t[`path_encoding_${reason.field}`];
    case "missing_adapter":
      return t.missing_adapter(reason.adapter);
    case "missing_adapter_override":
      return t.missing_adapter_override(reason.override_variable, reason.path);
    case "missing_runtime":
      return t.missing_runtime(reason.agent);
    case "missing_cli":
      return t.missing_cli(reason.program, reason.override_variable);
    case "old_cli":
      return t.old_cli(reason.agent, reason.version, reason.minimum);
    case "version_check":
      return t.version_check(reason.agent);
    case "version_timeout":
      return t.version_timeout(reason.agent);
    case "version_exited":
      return t.version_exited(reason.agent, reason.status);
    case "version_unknown":
      return t.version_unknown(reason.agent, reason.minimum);
  }
  return reason satisfies never;
}

export function chatSetupErrorDetail(reason: ChatSetupFailure): string | null {
  if (reason.code === "version_check" || reason.code === "cli_verification") return reason.detail;
  return reason.code === "cli_launch" ? reason.path : null;
}
