# 资料搜索显示正文片段

在全局搜索的「资料」分类中，文件名和标题命中优先，正文命中显示文件名、带高亮的原文片段和现有元信息。复用搜索行和高亮样式，不增加操作。对应真实引擎截图 `extra-search-body-dark.png` 和 `extra-search-body-light.png`。「全部」分类同样包含正文命中：资料预览仍最多显示三条，文件名和标题命中在前、正文命中在后，更多结果通过「查看更多」进入「资料」分类。

隐藏资料的正文索引会删除，隐藏项计数仍统计文件名和标题命中。正文索引异步建立，已完成的批次会刷新当前搜索结果；本增量不增加首次索引进度提示。

## 复现截图

安装依赖和浏览器（`pnpm install`、`pnpm --filter @catch/desktop-ui exec playwright install chromium`），并准备仓库指定的 Rust 工具链后，在仓库根目录运行：

```sh
CATCH_SEARCH_CAPTURE=1 pnpm --filter @catch/desktop-ui exec playwright test -c playwright.engine.config.ts e2e-engine/search.spec.ts --project chromium -g "a document is found"
```

截图模式将引擎和浏览器时钟固定到 `2026-11-17T16:38:00+08:00`，浏览器使用 `Asia/Shanghai` 时区；普通测试不生成截图。配置会启动真实引擎及隔离的 `projects.json` fixture。测试等待 `script-report.docx` 的「中文资料预览」正文命中、高亮及原文上下文出现后，在 1280×800 视口切换深浅色并捕获截图，输出到 `apps/desktop/ui/test-results/` 下对应测试目录，同时作为测试附件保存。随后验证切回「全部」后该正文结果仍带高亮显示。此状态不使用 `?search-body` 或浏览器 mock。
