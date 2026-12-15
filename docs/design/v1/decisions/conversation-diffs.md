# 会话中的统一 diff

工具详情的 `file_diff` 和「本轮变更」共用 Pierre `FileDiff`，用统一视图、行号、增删标记与行内差异代替旧、新两栏及自绘正文。保留现有路径标题、文件统计和逐次修改分组，不显示组件自带文件头。同一路径的多个记录片段分别展示，行号相对于记录片段，不推断完整文件的行号。

第一版只显示纯文本，不做语法高亮、左右分栏或展开未改动行的交互。没有文本差异时保留现有提示。先用 jsdiff 的 40 ms 超时生成 patch，再交给 Pierre 渲染；比较超时，或实际 diff 片段（含上下文）超过 2000 行 / 256,000 字符时，显示完整的修改前后原文，避免大量行 DOM 阻塞桌面。大文件内的小改动仍显示统一 diff，渲染器只解析片段；统计与正文共用同一次比较，降级显示不会丢弃已算出的增删统计。`MultiFileDiff` 的自动解析路径不能安全处理超时，因此使用同一渲染器的预解析 `FileDiff` 入口。组件随展开的正文懒加载，禁用 worker，使用 Shiki JS 引擎，不修改打包 CSP。

颜色、字体、字号、行高和间距通过 CSS 变量读取 Catch 主题角色；Shadow DOM 内的文本前景和背景使用注册的 CSS 变量主题，浅色/深色切换无需重建 diff。新增强调色只用于行内变化。

## 设计对照

基准为 [全部项目的会话画板](../all-projects-conversation.png)及 `source/Conversations.dc.html`。画板中的工具默认折叠；展开后的 diff 是此项已确认的补充状态，不改变会话列表、时间线、工具折叠入口和主要操作层级。

`pnpm --filter @catch/desktop-ui screens` 的 `diff-screens.ts` 场景生成 `extra-tool-diff.png`、`extra-turn-diff.png` 及对应的 `extra-light-*` 图片。使用 `SCREENS=diff pnpm --filter @catch/desktop-ui screens` 在本地查看。

## 构建约束

只在 Pierre 的导入边界裁剪 Shiki 语言目录及可选主题目录；保留真实的高亮核心和 JS 正则引擎；未选用的 Highlights 和 Oniguruma 后端以显式报错的入口裁剪。构建检查拒绝重新引入这些后端及 `@shikijs/langs` / `@shikijs/themes`。以后添加语法高亮或预置主题时必须同时调整目录策略和 CSP 测试。升级 `@pierre/diffs` 时必须重新核对 `apps/desktop/ui/scripts/plain-diff-catalogs.ts` 的裁剪表，并在 Chromium 和 WebKit 下运行 `e2e/file-diff.spec.ts`；模块 id 检查不能发现纯文本路径开始依赖被裁剪入口或目录内容的运行时变化。

浏览器 e2e 使用 `tauri.conf.json` 的打包 CSP，验证两个入口、行内变化、主题切换、懒加载、空文件和收起重开，并检查 CSP 违规、worker 和意外的 WASM/语言/主题请求。Chromium / WebKit 是 WebView2 / WKWebView 的近似验证；安装器体积和实际桌面运行结果须单独标注，不能用前端 gzip 大小代替。

## 已知性能边界

40 ms 是每个 diff 块的比较超时，不是整条工具详情的总耗时上限。多个 `file_diff` 块在渲染时同步逐块比较，耗时可能累积，且不包含后续 patch 格式化和 Pierre 解析、渲染。整条详情的总比较预算或跨帧调度不在本次第一版范围内。

## 文件只读预览

会话文件引用和资料的纯文本分支共用懒加载的 Pierre `File`。两处显示行号，正文只按 `text` 渲染，禁用 worker，复用同一个 CSS 变量主题与语言目录裁剪策略，不新增依赖或改变打包 CSP。图片、Markdown、CSV/TSV、HTML 的专用预览及错误、重试、截断、位置提示不变。

`File` 位于 Pierre React `Virtualizer` 内，只挂载可见窗口附近的行。引用用 `selectedLines` 控制整行高亮；首次正文出现后，下一帧校准主题决定的实际行高并通过 `VirtualizedFile.scrollToLine` 居中定位。后续滚动窗口更新不重新定位，关闭重开会重新定位。纯文本初始行高不能沿用 Pierre 默认的 20px，否则它与主题的行高不同，长文件的缓冲高度和位置会偏移。

文件内容不归一化；CRLF、LF、CR、末尾空行和中文/组合字符按原文传入。选择行号相对 `first_line` 换算；当前核心的文本预览总从第 1 行开始。Pierre 没有行号偏移选项，非 1 起始行仅更新 gutter 的标签 span，保留相对行号属性供选区使用。升级组件时须同时验证这个标签结构及空行语义。

引用正文保持横向滚动，资料纯文本保持自动换行。对话框内容区内的虚拟视口随可用高度收缩；资料正文也填满面板的可用高度，截断提示和默认应用入口在视口外保持可达。虚拟 DOM 不包含文件的全部行，因此两处提供「复制预览内容」按钮，将本次预览的全部原始文本交给现有剪贴板 API；截断文件仍只复制已经读取的预览部分。全文查找不在本次范围。

### 设计与验证

对照 `all-projects-conversation.png`、`all-projects-artifact-preview.png`、`artifacts.png` 及已确认的文件引用设计决定。新增行号与整行选区，预览工具栏和主要操作层级不变。`file-reference-screens.ts` 的普通/窄窗口预览，以及 `file-preview-screens.ts` 的资料纯文本和大文件定位场景，均提供浅色/深色截图。资料纯文本示例复用设计稿的流式读取方案正文，改变扩展名仅用于触发该测试分支；大文件重复设计稿中的「方案」。

`file-preview.spec.ts` 在打包 CSP 下覆盖两个入口、5 万行虚拟滚动、第 4 万行定位、末尾空行、混合换行、中文/emoji、原样 HTML、截断与越界提示、主题切换、关闭重开，以及无 worker/WASM/语言目录请求。`file-references.spec.ts` 保留图片、重试、焦点恢复和窄窗口回归；CI 路径分类为渲染器及其 e2e 启用完整 Chromium 和 macOS WebKit 套件。

## 后续：统一语法高亮

第 2 项将上述纯文本策略更新为[白名单语法与共享 CSS 变量主题](syntax-highlighting.md)。大文件、复杂 diff 和加载失败仍使用纯文本；原有虚拟滚动、选区、复制与截断行为不变。新的决定记录配色和懒加载目录策略。
