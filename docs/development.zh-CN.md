# 开发 Catch

[返回首页](../README.zh-CN.md) · [参与贡献](../CONTRIBUTING.md)

## 首次启动桌面端

1. 安装 [Node.js](https://nodejs.org/)（22.18 或更高版本）和 pnpm。没有 pnpm 时，运行 `npm install --global pnpm@10.28.0`。
2. 安装系统编译依赖。
   - macOS 运行 `xcode-select --install` 安装 Xcode Command Line Tools。已安装 Xcode 或命令行工具时可跳过。
   - Windows 安装 Microsoft C++ Build Tools，勾选 **Desktop development with C++**，并确认已安装 WebView2 Runtime。安装入口见 [Tauri 的 Windows 环境要求](https://v2.tauri.app/start/prerequisites/#windows)。
   - Linux 上编译桌面端时，按发行版安装 [Tauri 的系统依赖](https://v2.tauri.app/start/prerequisites/#linux)，其中包括 WebKitGTK 4.1 开发包。
3. 通过 [Rust 官网](https://rust-lang.org/tools/install/) 安装 rustup。Windows 使用 MSVC 工具链。安装后重新打开终端，让 `cargo` 进入 `PATH`。
4. 在仓库根目录执行以下命令。`cargo --version` 首次运行可能会下载 [仓库锁定的 Rust 工具链](../rust-toolchain.toml)。

   ```sh
   cargo --version
   pnpm install --frozen-lockfile
   pnpm dev
   ```

`pnpm start` 会执行 `pnpm dev`，后者是 `pnpm tauri dev` 的简写。桌面窗口读取本机会话。
每次启动前，`pnpm dev` 会准备续聊（「接着做」）用的 Claude 和 Codex 适配器及其 Node.js 运行时。第一次需要联网下载，之后按校验值跳过。
下载失败时窗口照常打开，历史可以浏览。联网后运行 `pnpm agents:bundle`，再重新运行 `pnpm dev`。Claude Code 和 Codex CLI 需要自行安装。
浏览器预览请按下方[浏览器预览](#浏览器预览)的说明启动 `catch-dev-server` 和 `dev:engine`。
前端依赖变更后重新执行 `pnpm install --frozen-lockfile`。

如果提示端口 5173 已被占用，先停止占用该端口的开发服务器，再重试。`dev:engine` 默认也用这个端口。

## 在 macOS 上打本地包

`pnpm tauri build --debug --bundles app` 生成 `target/debug/bundle/macos/Catch Dev.app`。第一次构建时，
会在 `~/Library/Application Support/Catch Dev Signing/` 创建一张只属于这台电脑的签名证书，之后每次构建都用它签名。
因此在 Catch Dev 里授予过的「桌面」「文稿」等文件夹访问权限，换成其他分支的构建后仍然有效。

- 不需要 Apple 开发者账号。证书只在构建期间载入一个单独的临时钥匙串，构建结束即移除，不改动登录钥匙串。
- 改用这种签名后的第一份包会再询问一次权限，之后不再询问。
- 删除这个目录后，下次构建会创建新证书，权限需要重新授予一次。
- 构建输出「本机签名设置失败」时，这份包使用临时签名，权限不会保留到下一次构建。按提示在 Mac 本机登录后的终端里重新构建。

## 浏览器预览

在仓库根目录执行 `pnpm install --frozen-lockfile` 后，启动使用隔离样例的开发服务器。

```sh
cargo run -p catch-dev-server -- --fixture fixtures/engine-preview/design.json --port 4180 --now 2026-11-17T16:38:00+08:00
```

在另一个终端的仓库根目录运行 `pnpm --filter @catch/desktop-ui dev:engine`，打开终端显示的地址。界面通过真实引擎读取样例，不会导入个人会话。用完后在两个终端按 Ctrl+C 退出。

## 验证命令行工具

以下命令供开发时验证索引、搜索和按行溯源，会读取本机会话并使用开发版的数据目录。同步前先退出开发版桌面应用，以免同时写入。日常复用会话见 [Markdown 会话库与 Skill](../README.zh-CN.md#markdown-会话库与-skill)。

```sh
cargo run -p catch-cli -- sync
cargo run -p catch-cli -- search "登录"
cargo run -p catch-cli -- --json artifacts
cargo run -p catch-cli -- file README.md --lines 1-10
```

把关键词、路径和行号换成自己的。相同行可能出现在多次修改中，请回到对话核对。没有匹配时，搜索命令返回退出码 1。

开发版在同步前核对已执行迁移的 SQL 校验值。内容变动时，启动终端会报出数据库和迁移文件。恢复原文件，再把改动写到新编号的迁移里。旧数据库首次打开时以当前 SQL 建立校验基线。

## 官网

中英双语官网在 `apps/website`，独立静态构建，不启动桌面应用或读取本机会话。
运行 `pnpm --filter @catch/website dev` 开发，`pnpm --filter @catch/website check` 检查和构建。
语言规则、浏览器测试和 GitHub Pages 配置见 [官网说明](../apps/website/README.md)。

## 提交前检查

- 安装检查工具 `cargo install --locked cargo-deny cargo-nextest cargo-shear@1.11.0`。开发时先跑相关测试，提交后、推送前运行 `pnpm check:local`。默认基线为 `origin/main`，堆叠 PR 加 `--base <下层分支>`。
- 加 `--plan` 只预览命令，加 `--full` 强制执行完整 Rust 和桌面 UI 检查。可选安装 `sccache` 复用依赖编译结果。每个工作目录保留独立的 `target/`。详见[本地检查](testing.md#local-checks)。
- 开发规则见 [AGENTS.md](../AGENTS.md)，架构见 [docs/ARCHITECTURE.md](ARCHITECTURE.md)，技术决策见 [docs/adr/](adr/)。
