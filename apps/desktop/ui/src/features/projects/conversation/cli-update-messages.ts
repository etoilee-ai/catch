import { defineMessages } from "../../../lib/i18n";
import type { CliUpdateMethod } from "../../../api";

export const cliUpdateMessages = defineMessages(
  {
    hint: "更新后会自动检查并恢复这条对话，历史仍可查看。",
    checkTitle: (name: string) => "检查 " + name + " CLI 更新",
    available: (name: string) => name + " CLI 有新版本",
    ahead: (name: string) => name + " CLI 已高于当前渠道版本",
    current: (name: string) => name + " CLI 已是最新版本",
    version: (version: string) => "当前版本 " + version,
    updated: (name: string, version: string) => name + " CLI 已更新至 " + version,
    looking: "正在检查新版本…",
    noRelease: "无法确认最新版本。请稍后重试，或按原安装方式手动检查。",
    notVerified: "未能确认更新后的版本。请重新检查，或查看手动更新步骤。",
    standaloneManual: "在终端中只运行与原安装方式对应的命令，完成后可重新检查版本。",
    retryCheck: "重新检查",
    close: "关闭",
    requestTitle: (name: string) => `更新 ${name} CLI`,
    update: "更新并继续",
    manual: "手动更新",
    showManual: "查看手动更新步骤",
    hideManual: "收起手动更新步骤",
    chooseMethod: "请选择原来的安装方式，只运行对应的一条更新命令。完成后回到 Catch，会自动检查并继续。",
    check: "检查并继续",
    preparing: "正在识别安装方式…",
    updating: "正在更新，完成后将自动检查版本…",
    checking: "正在检查版本并恢复对话…",
    planFailed: "无法识别更新方式",
    updateFailed: "更新未完成。可以重试，或查看手动更新步骤。",
    planChanged: "更新计划已变化。请确认最新状态后，再次点击更新。",
    unbound: "没能确认可更新的 CLI。请重新检查，或按原安装方式手动更新。",
    verificationFailed: "更新命令已结束，但当前版本仍无法用于对话。请手动更新，或检查是否安装了多个版本。",
    timeout: "更新超时。请检查网络后重试，或查看手动更新步骤。",
    unknown: "无法确认当前版本的安装方式，请按原来的安装方式手动更新。",
    custom: "当前使用手动指定的程序。请更新对应安装，并确认指定路径指向新版本。",
    missingManager: "找到了安装位置，但无法运行它的安装工具。请查看手动更新步骤。",
    elevation: "这是系统级安装，需要在有相应权限的终端手动更新。",
    unsupported: "当前安装暂不支持自动更新。请使用原来的安装工具更新。",
    active: "请先关闭这个 Agent 在 Catch 中已连接的对话，再重试更新。",
    occupied: "另一个更新正在进行。完成后可重新检查。",
    starting: "有对话正在连接，请稍后重试更新。",
    scope: (name: string, method: CliUpdateMethod) =>
      method === "native"
        ? `将使用 ${name} 自带的更新器更新本机 CLI，终端中的版本也会更新。`
        : `将通过 ${{ npm: "npm", homebrew: "Homebrew", winget: "WinGet" }[method]} 更新本机的 ${name} CLI，终端中的版本也会更新。`,
    manualHint: "在终端运行命令后，回到 Catch 会自动检查并继续。",
    method: (method: CliUpdateMethod) =>
      ({
        native: "原生安装",
        npm: "通过 npm 安装",
        homebrew: "通过 Homebrew 安装",
        winget: "通过 WinGet 安装",
      })[method],
    copyCommand: (method: CliUpdateMethod) =>
      ({
        native: "复制原生安装更新命令",
        npm: "复制 npm 更新命令",
        homebrew: "复制 Homebrew 更新命令",
        winget: "复制 WinGet 更新命令",
      })[method],
  },
  {
    hint: "After updating, Catch will check the version and reconnect this conversation. History stays readable.",
    checkTitle: (name) => "Check for " + name + " CLI updates",
    available: (name) => "A new version of " + name + " CLI is available",
    ahead: (name) => name + " CLI is newer than this channel",
    current: (name) => name + " CLI is up to date",
    version: (version) => "Current version " + version,
    updated: (name, version) => name + " CLI updated to " + version,
    looking: "Checking for updates…",
    noRelease: "Couldn’t confirm the latest version. Try again later or check with your original installer.",
    notVerified: "Couldn’t verify the updated version. Check again or view the manual update steps.",
    standaloneManual:
      "Run only the command for your original installation method in a terminal, then check again.",
    retryCheck: "Check again",
    close: "Close",
    requestTitle: (name) => `Update ${name} CLI`,
    update: "Update and continue",
    manual: "Update manually",
    showManual: "View manual update steps",
    hideManual: "Hide manual update steps",
    chooseMethod:
      "Choose your original installation method and run only its update command. Catch will check and continue when you return.",
    check: "Check and continue",
    preparing: "Identifying the installation…",
    updating: "Updating; the version will be checked automatically…",
    checking: "Checking the version and reconnecting…",
    planFailed: "Can't identify how to update",
    updateFailed: "The update did not finish. Retry, or view the manual update steps.",
    planChanged: "The update plan changed. Review its current state, then choose Update again.",
    unbound:
      "Catch couldn't confirm an update target. Check again or update with the original installation method.",
    verificationFailed:
      "The update command finished, but this version still can't start a conversation. Update manually or check for multiple installations.",
    timeout: "The update timed out. Check your connection and retry, or view the manual update steps.",
    unknown:
      "Catch can't identify how this version was installed. Update manually using your original installation method.",
    custom:
      "You're using a manually specified executable. Update its installation and make sure the configured path points to the new version.",
    missingManager:
      "Catch found the installation but can't run its package manager. View the manual update steps.",
    elevation:
      "This installation is managed system-wide. Update manually in a terminal with the required permissions.",
    unsupported:
      "This installation doesn't support automatic updates yet. Update with your original installation tool, then return here.",
    active: "Close this agent's connected conversations in Catch, then retry the update.",
    occupied: "Another update is running. Check again when it finishes.",
    starting: "A conversation is connecting. Retry the update shortly.",
    scope: (name, method) =>
      method === "native"
        ? `This updates your local ${name} CLI through its own updater, including the version used in your terminal.`
        : `This updates your local ${name} CLI through ${{ npm: "npm", homebrew: "Homebrew", winget: "WinGet" }[method]}, including the version used in your terminal.`,
    manualHint: "Run the command in your terminal. Catch will check and continue when you return.",
    method: (method) =>
      ({
        native: "Native installation",
        npm: "Installed through npm",
        homebrew: "Installed through Homebrew",
        winget: "Installed through WinGet",
      })[method],
    copyCommand: (method) =>
      ({
        native: "Copy native update command",
        npm: "Copy npm update command",
        homebrew: "Copy Homebrew update command",
        winget: "Copy WinGet update command",
      })[method],
  },
);
