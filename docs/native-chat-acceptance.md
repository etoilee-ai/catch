# 原生聊天验收

PR 的 `CI ok` 汇总按改动路径选中的 Linux 和 macOS 检查。Windows 的 Rust 测试在 `Windows validation`
中按需运行，正式发布也会在 Windows 打包前运行。Nightly 和正式发布都会验证 Windows 安装包。

- Apple Silicon Mac 在 GitHub Actions 打开 `macOS Dev package smoke`，可填写要验收的提交 SHA。
  从该运行下载 `Catch-macOS-ARM64`，解压外层压缩包和其中的 `Catch.zip`，得到未公证的 `Catch Dev.app`。
  只有手动运行才上传应用包。PR、`main` 和定时任务运行打包验收时只上传验收报告。
  定时验证每天在 `main` 上运行完整 Dev 安装包冒烟，包括 WebView 恢复。
- Intel Mac 从 `Nightly packages` 下载 `Catch-nightly-x86_64` 并安装其中的 DMG。需要调试版时，按下文在 Intel Mac 上从代码构建。
- Windows 在 GitHub Actions 打开 `Windows validation`，选择要验收的分支，以 `installer` 或 `all` 运行。
  从该运行下载 `Catch-Windows-X64`，解压并运行 `Catch_*_x64-setup.exe`。在 Apple Silicon 的
  VMware Fusion 中，使用 Windows 11 Arm 运行这个 x64 安装包。

## 从代码构建

先在终端安装并登录你自己的 Claude Code / Codex，确认各自 CLI 能正常运行。Catch 使用这些
Agent 的当前登录和默认会话目录，不负责登录，也不复制凭证。Claude 通过本机 CLI 执行；
维护中的 Codex ACP 通过本机 Codex CLI 的 app-server 读取和续接会话，沿用 CLI 的登录和模型配置。
打包的 ACP v2 适配器要求 Codex CLI 0.173.0 或更新版本。
需要 Node 22.18+、pnpm、仓库指定的
Rust 工具链及平台的 Tauri 构建依赖（macOS 为 Xcode Command Line Tools）。

```sh
pnpm install --frozen-lockfile
pnpm tauri build --debug --bundles app
```

构建会下载锁定版本的 Claude ACP、Codex ACP 和 Node.js，核验 SHA-256，提取适配器、
Node.js 运行时和许可证。Claude Code 和 Codex CLI 均由用户安装。
版本和校验值在 `scripts/claude-release.json`、`scripts/codex-release.json` 和 `scripts/node-release.json`。

CLI 安装在自定义路径时，可通过启动 Catch 的环境指定 `CATCH_CLAUDE_PATH` 或
`CATCH_CODEX_PATH`。开发时也可用 `CATCH_CLAUDE_AGENT_ACP_PATH` 或 `CATCH_CODEX_ACP_PATH`
指定独立的适配器可执行文件。请使用可执行文件的完整路径。设置后 Catch 直接运行它，
不经过随附的 Node.js 运行时，也跳过 CLI 版本检查；随附的 `codex-acp.mjs` 不能这样直接运行。
Finder 启动的应用不会自动继承当前终端里临时设置的环境变量。
变量指向的路径不是文件（不存在或是目录）时，应用会指明是哪个变量和路径；只有随附的适配器缺失时才提示重新安装 Catch。

## Windows 上的 Codex 写入验收

在 Windows 上，`--sandbox workspace-write` 指定文件权限模式。Codex CLI 0.171.0 未启用 Windows
沙箱后端时会把它回退为 `read-only`。旧会话仍然可以续接和回复，写入测试需要先配置沙箱后端。
本机支持 Microsoft Execution Containers（MXC）时，可用下列命令探测。若终端找不到 `codex`
命令，用 `&` 加可执行文件的完整路径替换它，并在启动 Catch 的环境中设置 `CATCH_CODEX_PATH`。

```powershell
codex -c windows.sandbox=mxc sandbox --include-managed-config --permission-profile :workspace -- cmd.exe /d /c echo MXC_OK
$LASTEXITCODE
```

看到 `MXC_OK` 和退出码 `0` 后，在 `%USERPROFILE%\.codex\config.toml` 中设置以下内容。已有
`[windows]` 段时，更新其中的 `sandbox` 键。MXC 无需管理员初始化。如果探测失败，按
[Codex 的 Windows 沙箱文档](https://learn.chatgpt.com/docs/windows/windows-sandbox) 配置本机支持的沙箱。

```toml
[windows]
sandbox = "mxc"
```

1. 在可丢弃的 Git 项目中运行 `codex exec --sandbox workspace-write "Reply only with OK."`，生成一条会话并确认启动信息显示 `sandbox: workspace-write`。
2. 重启 Catch，打开这条 Codex 会话，点「接着做」并确认历史回放。请 Codex 在当前项目目录创建 `codex-resume.md`，内容只有一行 `CODEX-WRITE-OK`。
3. 在项目目录运行 `Get-Content -LiteralPath .\codex-resume.md` 核对实际文件内容，再确认新消息出现在原会话里。

## 验收流程

1. 从项目页或搜索结果打开旧会话。只浏览时不应启动 Agent；原始工具输出来自本机源文件。
2. 点击「接着做」，确认原对话历史回放且输入框获得焦点。用中文输入检查候选词确认用的 Enter。
   确认候选词后，Enter 发送、Shift+Enter 换行。切到项目页再回来，运行和待回答的问题仍在。
3. 让 Agent 执行一个需要授权的操作。确认不点击就不执行，允许一次、拒绝和取消分别生效。
   再触发选择题或计划确认，检查选项及多选项的回答。
4. 检查成功工具默认折叠、失败展开；关闭简洁模式能看到全部工具，连续调用归组；展开完整输出
   才加载 diff；复制输出经过脱敏。查看图片、长输出末尾，向上滚动时不被新消息拉回底部。
5. 在运行及等待授权时分别点击「停止」。问题卡片退出等待；关闭连接后不残留运行。
   强制结束适配器时应显示中断原因，并提供重新连接或用上下文新开对话。
6. 在一个 Git worktree 会话点「换一个 Agent 做」。编辑上下文并加入一个测试用
   `API_TOKEN=not-a-real-secret123`；第二次预览中应打码。核对工作目录是这个 worktree，确认后
   只产生一个目标会话和一条首消息。导入完成后项目页显示「接力自 …」。
7. 关闭 Catch，在原 Agent CLI 中找到并继续上述会话。确认新会话在默认目录、CLI 列表及原生
   历史回放中都可见。
8. 用可丢弃的测试会话验收源文件消失后的行为：已有归档仍展示命令、状态及原输出长度，无法
   恢复已删除的输出。点「接着做」后选择「用这段上下文新开对话」，核对上下文并确认后才发送。
   文件按钮只显示已记录路径。检查 Git 历史只读，以及删除 index 从 archive 重建后仍有接力关系。
   请勿用正式会话做删除测试。
9. 让一轮对话运行，或停在等你批准时，分别点窗口的关闭按钮、按 ⌘Q（macOS 菜单「Quit」）和
   Alt+F4（Windows）。确认先出现「关闭 Catch？」并写明有几个对话会被中断；「取消」和 Esc 后
   对话继续，「继续关闭」后 Catch 退出，进程列表里没有残留的适配器和 Agent 进程。没有进行中
   的对话时直接关闭，同样不残留进程。下次打开时被中断的那轮显示「中断了」。macOS 程序坞
   右键「退出」和关机注销不经过确认（见 ADR-0006「Quitting」）。

真实订阅额度计量、Claude/Codex 实际回放、CLI 列表显示以及 macOS/Windows 原生输入法仍需本机验收。
自动化测试使用协议内存通道和测试数据，不会发起真实模型请求或消耗订阅额度。
