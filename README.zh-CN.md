<img src="apps/website/public/catch.png" width="64" alt="">

# Catch

[English](README.md) · [官网](https://etoilee-ai.github.io/catch/zh/) · [下载](https://etoilee-ai.github.io/catch/zh/#downloads) · [Markdown 会话库与 Skill](#markdown-会话库与-skill) · [试用样例](docs/development.zh-CN.md#浏览器预览) · [隐私与数据](PRIVACY.zh-CN.md) · [开发计划](ROADMAP.md)

**把对话存成 Markdown，让 Agent 引用原话。**

Catch 把本机的 **Claude Code** 和 **Codex** 会话按项目整理成 Markdown 文件。搜一句记得的话，就能回到原对话。装上可选的 **Catch Skill**，Agent 也能查找并引用原文。浏览历史无需注册 Catch 账号，也不调用模型。

![Catch 首页，按项目显示示例会话和每日活动](docs/design/v1/daily-activity.png)

*桌面界面使用[样例数据](fixtures/engine-preview/design/README.md)，支持中文和英文。*

## 开始使用

- **先看样例。** 按[浏览器预览说明](docs/development.zh-CN.md#浏览器预览)启动隔离的样例环境，不读取个人会话。在样例项目的资料里打开 `PRD.md`，沿着修改记录回到当时的对话。
- **使用自己的历史。** 按[开发指南](docs/development.zh-CN.md)从源码启动桌面端。Catch 会读取本机会话并建立归档。首次启动时可以关闭 Markdown 导出。建议先了解[数据保存位置和控制方式](PRIVACY.zh-CN.md)。
- **安装 Catch。** [下载 Catch](https://etoilee-ai.github.io/catch/zh/#downloads)，可选 macOS 正式版（Apple Silicon 或 Intel）或 Windows x64 测试版（Beta）。Windows 安装包暂未使用 Authenticode 签名，首次安装时 SmartScreen 可能提示发布者未知。Catch 会单独验证应用内更新的签名。

## 找回一次决策

1. **找到当时做的事。** 搜一句自己的提问，或打开项目查看相关对话和资料。
2. **回到修改现场。** 打开资料的修改记录，查看当时的提问，跳回原对话。手工修改或通过脚本、终端命令完成的修改可能没有记录。
3. **接着做。** 原会话可用时，可以直接续聊。登录、权限和费用沿用你选择的 Agent。

Catch 可以收录安装时磁盘上仍有的历史，以及之后读到的记录。收录前已经删除的对话无法恢复。归档会记住文件位置和部分修改线索，请另外备份文件原件。

## Markdown 会话库与 Skill

**推荐用本机 Markdown 会话库和 Catch Skill 复用历史对话。** 比如，你可以让 Codex 查阅之前与 Claude Code 讨论过的方案，接着做上次没做完的事。

1. 打开「设置 → 会话复用」，点击「阅读会话库」，确认项目已有 Markdown 文件。每段对话对应一份文件。
2. 在「Agent Skill」里，给常用的 Agent 安装 Skill。它会告诉 Agent 会话库的位置，以及如何按库里的 `AGENTS.md` 阅读原文。
3. 展开「查看使用示例」，选择项目，复制提问并粘贴到 Agent 中。提问里会附上项目目录，安装 Skill 前也可以先试用。

> 我们上次是怎么确定这个项目的登录流程的？请引用当时的对话，再列出还没解决的问题。

复制提问不会发送消息。发送前请先确认内容。会话库中可能包含归档对话和隐藏项目，Agent 读到的内容可能会发送给它的模型。

## 隐私与参与

浏览和索引在本机进行，生成的 Markdown 文件可以用其他编辑器打开。配置了上报服务的版本**错误诊断和使用统计均默认关闭**，可在「设置 → 通用」分别开启。后台归档、联网行为及目录排除见[隐私说明](PRIVACY.zh-CN.md)。

[参与贡献](CONTRIBUTING.md) · [架构](docs/ARCHITECTURE.md) · [私下报告安全问题](SECURITY.md) · [行为准则](CODE_OF_CONDUCT.md)

[MIT 许可证](LICENSE) · [第三方声明](THIRD_PARTY_NOTICES.md)
