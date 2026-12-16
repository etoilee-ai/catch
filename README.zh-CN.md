<h1 align="center"><img src="apps/website/public/catch.png" width="42" height="42" align="absmiddle" alt=""> Catch</h1>

<p align="center">
  <strong>换个 Agent，不用从头讲。</strong><br>
  昨天和 Claude Code 定的需求，今天让 Codex 查到原话，接着写代码。
</p>

<p align="center">
  <strong><a href="https://etoilee-ai.github.io/catch/zh/#downloads">下载 Catch</a></strong>　macOS · Windows x64 测试版
</p>

<p align="center">
  <a href="https://etoilee-ai.github.io/catch/zh/">
    <picture>
      <source media="(prefers-reduced-motion: no-preference)" srcset="docs/design/website/handoff-zh-demo.webp">
      <img src="docs/design/website/handoff-zh.webp" width="100%" alt="海报设计工具示例。昨天和 Claude Code 约定下载时才需要登录。今天让 Codex 按约定改按钮，它引用原话，让用户直接进入编辑器。">
    </picture>
  </a>
</p>

<p align="center">
  <a href="https://etoilee-ai.github.io/catch/zh/">官网演示</a>　·　<a href="#markdown-会话库与-skill">设置 Catch Skill</a>　·　<a href="PRIVACY.zh-CN.md">隐私与数据</a>　·　<a href="README.md">English</a>
</p>

## 点「开始制作」，要先登录吗？

昨天你和 Claude Code 定下了海报工具的登录规则。今天换 Codex 做首页，怎么让它知道当时的决定？

Catch 把两个助手的对话按项目整理成**本地 Markdown 文件**。你可以自己查，也可以让助手查。

| 你记得的线索 | 怎么找 |
| --- | --- |
| 一句「点下载时再登录」 | 在[搜索示例](https://etoilee-ai.github.io/catch/zh/#find)里输入「下载」，打开原对话。 |
| 改过首页文案 | 从文件的修改记录回到当时的提问，看看为什么要换掉「立即注册」。 |
| 只记得讨论过登录 | 请 Codex 引用上次定的规则，核对出处后再改按钮。 |

## 安装和第一次使用

1. [下载安装包](https://etoilee-ai.github.io/catch/zh/#downloads)。Mac 可选 Apple Silicon 或 Intel，Windows x64 目前为测试版。
2. 打开 Catch，等它按项目整理电脑上已有的对话。每段对话默认保存为一份本地 Markdown 文件。想关闭导出，可在首次启动时展开「管理数据」。
3. 搜一句自己说过的话，点开结果阅读原文。原会话可用时，选择「接着做」就能和原来的助手继续聊。

Windows 安装包暂未使用 Authenticode 签名，首次安装时 SmartScreen 可能提示发布者未知。Catch 会单独验证应用内更新的签名。

## Markdown 会话库与 Skill

1. 打开「设置 → 会话复用」，点击「阅读会话库」，确认项目已有 Markdown 文件。你也可以用自己喜欢的编辑器打开它们。
2. 展开「查看使用示例」，选择项目，复制一条带有项目目录的提问，粘贴到常用的助手中。保留目录，把问题换成你想找的事。
3. 如果经常这样用，在「Agent Skill」下为助手安装 Catch Skill。它会告诉助手去哪里找会话库，以及如何按库里的 `AGENTS.md` 阅读原文。

> 上次说好用户什么时候才需要登录？请先引用原话，标出文件名和行号，再按这个决定改首页的「开始制作」按钮。找不到依据就先别改。

复制不会发送消息。发送前请检查内容。会话库可能包含归档对话和隐藏项目。助手读到的内容可能会发送给它的模型，登录、权限和费用沿用你选择的助手。

## 隐私和记录范围

- 浏览和搜索都在本机完成，无需注册，也不调用模型。错误诊断和使用统计默认关闭。[查看数据位置、后台归档和排除设置](PRIVACY.zh-CN.md)
- Catch 能收录首次使用时电脑上仍有的历史和之后读到的记录。收录前已删除的对话无法恢复。
- 手工、脚本和终端命令所做的修改可能没有记录。Catch 只保存文件位置和部分修改线索，请另外备份文件原件。

## 开发和参与

[用隔离样例试用桌面界面](docs/development.zh-CN.md#浏览器预览) · [从源码运行](docs/development.zh-CN.md) · [参与贡献](CONTRIBUTING.md) · [架构](docs/ARCHITECTURE.md) · [开发计划](ROADMAP.md)

[私下报告安全问题](SECURITY.md) · [行为准则](CODE_OF_CONDUCT.md) · [MIT 许可证](LICENSE) · [第三方声明](THIRD_PARTY_NOTICES.md)
