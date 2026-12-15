# 统一语法高亮（配色待人工审阅）

工具 diff、「本轮变更」、会话文件引用、资料纯文本预览和 Markdown 代码块使用同一个 Pierre Shiki JS 实例及 CSS 变量主题。Markdown 的共用入口也覆盖资料 Markdown 和展开后的提示词。只改变 token 的前景色，保留字体、字号、布局、行号、diff 增删背景与引用选区；不新增工具栏、语言选择或语法推测。

## 配色

新增 8 个 `--color-syntax-*` 角色，取自已有 palette。Shiki 的 CSS 变量主题将 TextMate scope 映射到这些角色；不是逐个语言另设配色。类型/函数/属性名共享 function 角色，常量/数字/部分属性值共享 constant 角色；普通变量仍可使用正文色，具体由语法定义决定。关闭主题自带的粗体和斜体，深浅色切换只更新 CSS 变量，不重新解析内容。

| 角色 | 用途（Shiki scope 类别） | 深色 | 浅色 |
| --- | --- | --- | --- |
| keyword | 关键字、操作符 | `#b59cf0` | `#7355ad` |
| string | 字符串、标签、Markdown 行内代码 | `#7fd1c0` | `#087368` |
| constant | 数字、常量、部分属性/变量 | `#f0a58a` | `#a64527` |
| comment | 注释 | `#8d8e96` | `#646b76` |
| function | 函数、类型、属性名 | `#91b5ff` | `#3463c8` |
| parameter | 函数参数 | `#dfba7c` | `#795416` |
| punctuation | 标点 | `#c9cad0` | `#565d69` |
| link | Markdown 链接 | `#91b5ff` | `#3463c8` |

`diff` 语法的增删 token 沿用 `--color-diff-added` / `--color-danger`，修改 token 用 keyword。合并前核对深浅色截图。

## 语言和打包

白名单为 typescript、tsx、javascript、json、rust、python、shellscript、markdown、css、html、yaml、toml、diff。文件按扩展名、代码块按显式语言标记选取，统一处理 ts/js/mjs/cjs/mts/cts/jsx/rs/py/sh/bash/zsh/md/htm/yml/patch 等别名；无标记、未知语言及白名单外语言显示纯文本，不猜测内容。

`scripts/plain-diff-catalogs.ts` 在 Pierre 的 `shiki/langs` 导入边界生成白名单目录，并从 Pierre 已声明的 Shiki 依赖解析各语言的动态导入，因此不新增 npm 依赖。HTML 的 JS/CSS 子语法也在白名单中。构建检查拒绝非白名单 grammar、预置主题、Highlights、Oniguruma，并拒绝把 grammar 合入启动入口。语言在首次需要时加载；HTML 会同时加载它依赖的 JS/CSS。

三个渲染入口通过 `getSharedHighlighter` / `getHighlighterIfLoaded` 共享实例，不创建另一套 Shiki。继续禁用 worker、只使用 JS 正则引擎，不修改打包 CSP。升级 Pierre/Shiki 时须复核目录导入位置、语法的依赖闭包、CSS-variable token 名称、Pierre `getTokenOptions` 的 `tokenizeTimeLimit: 0` 及浏览器兼容性，运行所有语法的真实引擎测试及打包 CSP 下的 Chromium / WebKit e2e。

## 可读性与性能边界

加载期间先保留纯文本；语言或引擎加载失败仍显示纯文本。Markdown 在流式更新时保持纯文本，消息完成后才高亮；折叠预览不启动高亮。token 以 React 文本节点呈现，不注入高亮 HTML，按 UTF-16 offset 保留原始换行、制表符、中文与组合字符；若返回的 token 与原文不符则保留原文。

所有入口在请求语法前检查内容：超过 100,000 个 UTF-16 单元、2,000 行或任一行超过 2,000 个单元时，保留纯文本。diff 检查实际 patch，不因未显示的大段上下文加载语法。原有 40 ms 比较超时和 diff 正文降级保持不变；文件仍虚拟滚动，超长文件并不因此截断。此限制约束输入工作量，不是可中断的高亮耗时保证；JS 正则引擎仍在主线程运行。Markdown 与 Pierre 文件/diff 路径一致，显式设 `tokenizeTimeLimit: 0`：Shiki 默认的 500 ms 单行软限制会静默返回残缺 token，并把中途语法状态传给下一行，不能当作纯文本降级，也无法中断单次正则执行。模拟时钟的真实分词回归覆盖此边界。

## 设计对照与截图

基准为 `all-projects-conversation.png`、`all-projects-artifact-preview.png`、`artifacts.png`、`prompts.png` 及 `source/Conversations.dc.html`、`Artifacts.dc.html`、`Prompts.dc.html`。新增语法色是本项确认的变化；折叠内容、入口、主要操作层级不变。

`syntax-screens.ts` 覆盖会话 Markdown、资料纯文本、资料 Markdown、展开提示词，复用设计适配器任务已有代码；仅测试场景改变文档扩展名/内容以触发各分支。`diff-screens.ts` 覆盖工具和本轮变更，`file-reference-screens.ts` 覆盖普通/窄窗口文件引用，`file-preview-screens.ts` 覆盖纯文本及第 40,000 行定位。各场景使用 1280 × 800、2 倍像素密度、zh-CN、相同示例与固定时间；窄窗口是 720 × 720。使用 `SCREENS=syntax,diff,file-reference,file-preview pnpm --filter @catch/desktop-ui screens` 生成本地截图。

单元测试覆盖别名、长度边界、13 种真实 JS 引擎语法、HTML 子语法、流式结束切换、原始文本与 theme token 约束。浏览器测试在打包 CSP 下覆盖首用加载、跨入口复用、主题切换、加载失败降级，并保留引用定位、5 万行文件、截断提示、窄窗口及错误重试的回归。macOS WebKit 验证由 CI 执行；本地 Chromium 不替代真实桌面 WebView 验证。
