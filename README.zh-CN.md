<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/design/website/wordmark-dark.png">
    <img src="docs/design/website/wordmark-light.png" width="144" alt="Catch">
  </picture>
</p>

<h1 align="center">换个 Agent，不&NoBreak;用&NoBreak;从&NoBreak;头&NoBreak;讲。</h1>

<p align="center">
  昨天和 Claude Code 定的需求，今天让 Codex 查到原话，接着写代码。<br>
  Catch 按项目把对话存为本地 Markdown 文件，你和助手都能查。
</p>

<p align="center">
  <strong><a href="https://etoilee-ai.github.io/catch/zh/#downloads">下载 Catch</a></strong>　macOS&nbsp;·&nbsp;Windows&nbsp;x64&nbsp;测&NoBreak;试&NoBreak;版　<a href="https://etoilee-ai.github.io/catch/zh/#find">在&NoBreak;线&NoBreak;演&NoBreak;示</a>&nbsp;·&nbsp;<a href="README.md">English</a>
</p>

<p align="center">
  <a href="https://etoilee-ai.github.io/catch/zh/#agents">
    <picture>
      <source media="(max-width: 620px)" srcset="docs/design/website/handoff-zh-mobile.webp">
      <img src="docs/design/website/handoff-zh.webp" width="100%" alt="海报工坊示例。用「开始制作」找回对话，Codex 引用首次下载.md 第 11 行，确认下载时才需要登录。">
    </picture>
  </a>
</p>

<p align="center">
  原图　<a href="apps/website/public/screens/zh-search.webp">跨助手搜索</a>&nbsp;·&nbsp;<a href="apps/website/public/screens/zh-conversation.webp">项目对话</a>&nbsp;·&nbsp;<a href="apps/website/public/screens/zh-files.webp">资料出处</a>
</p>

## 快速上手

1. **[下载并打开 Catch](https://etoilee-ai.github.io/catch/zh/#downloads)**。本机已有的对话会按项目归类，默认每段对话导出一份 Markdown 文件。首次启动时可在「管理数据」中关闭导出。
2. **找回原话**。搜一句自己说过的话，点开结果查看上下文。在[在线演示](https://etoilee-ai.github.io/catch/zh/#find)里搜「开始制作」试试。之前说好的是点按钮就登录，还是下载时才登录？
3. **继续工作**。原会话可用时，点「接着做」和原助手续聊，也可以[换个 Agent 接着做](#换个-agent-接着做)。

<details>
<summary>macOS 和 Windows 安装说明</summary>

Mac 用户可在「关于本机」查看芯片，选择 Apple Silicon 或 Intel。Windows x64 测试版安装包暂未使用 Authenticode 签名，首次安装时 SmartScreen 可能提示发布者未知。Catch 会单独验证应用内更新的签名。

</details>

## 换个 Agent 接着做

已经找到原对话？可以把昨天和 Claude Code 定下的登录规则交给 Codex 实现。先确认本机已安装 Codex CLI 并登录。

1. 打开原对话，点「接着做」旁的下拉箭头，选择 **「换个 Agent 接着做」**。
2. 选择 Codex，编辑要带过去的上下文，补充指令「按昨天的决定改首页的『开始制作』按钮」。
3. 点「脱敏并预览」，核对发送内容和工作目录，确认后点「发送并开始」。

<a name="markdown-会话库与-skill"></a>

## 让 Agent 核对当时的决定

忘了在哪次对话里做的决定？让 Codex 查阅这个项目的会话库，无需先安装 Skill。

1. 在「设置 → 会话复用」中点「阅读会话库」，确认项目里已有 Markdown 文件。
2. 点「查看使用示例」，选择项目，复制 **「回顾关键决策」** 的提问。
3. 粘贴给 Codex，保留项目路径和阅读说明，只替换问题。

> 点「开始制作」时需要登录吗？请引用我和 Claude Code 讨论时的原话，检查后来有没有改过，标明文件名和行号。找不到依据就告诉我，先别改代码。

在[官网示例](https://etoilee-ai.github.io/catch/zh/#agents)中，点「首次下载.md · 第 11 行」就能核对 Codex 引用的原话。

经常查阅历史，可以在「会话复用 → Agent Skill」里安装 **Catch Skill**。它会告诉助手去哪里找会话库，以及如何按库里的 `AGENTS.md` 阅读原文。

## 隐私和记录范围

- 浏览和搜索都在本机完成，无需注册，也不调用模型。错误诊断和使用统计默认关闭。[隐私与数据](PRIVACY.zh-CN.md)
- 复制提问不会发送消息。会话库可能包含归档对话和隐藏项目，发送前请核对范围。助手可能把读到的内容发给模型，登录、权限和费用沿用你选择的助手。
- 收录前已删除的对话无法恢复。手工、脚本和终端命令所做的修改可能没有记录。Catch 只保存文件位置和部分修改线索，请另外备份文件原件。

## 更多工具

- [**Agent Doctor**](https://etoilee-ai.github.io/agent-cli-maintenance/zh-cn/) · 升级后还是旧版？查查终端在用哪一份 Claude Code 或 Codex CLI。
- [**OpenHoot**](https://github.com/etoilee-ai/openhoot) · 按住右侧 Option 键离线听写，连按两次向助手口述任务（macOS 15+）。
- [**HeyDeer**](https://heydeer.ai/) · 合并前自动审查 GitHub PR，指出潜在问题。开源项目免费。

## 开发和参与

Catch 使用 [Agent CLI Maintenance SDK](https://github.com/etoilee-ai/agent-cli-maintenance) 检查和更新本机的 Claude Code 和 Codex CLI。

[用隔离样例试用桌面界面](docs/development.zh-CN.md#浏览器预览) · [从源码运行](docs/development.zh-CN.md) · [参与贡献](CONTRIBUTING.md) · [架构](docs/ARCHITECTURE.md) · [开发计划](ROADMAP.md)

[私下报告安全问题](SECURITY.md) · [行为准则](CODE_OF_CONDUCT.md) · [MIT 许可证](LICENSE) · [第三方声明](THIRD_PARTY_NOTICES.md)
