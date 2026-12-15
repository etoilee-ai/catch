# 同名项目的路径提示

侧栏、首页和「全部项目」按项目分别列出会话。两个项目同名时，在项目名后补上足以区分它们的最短路径。例如 `adapter/work` 和 `layout/work` 分别显示为「work（adapter）」和「work（layout）」。

项目标题、项目筛选、会话库和资料预览沿用这套名称。搜索结果保留会话所属的项目，首页按各项目自己的活动记录统计对话和资料。

## 设计对照

沿用 `home.png` 和 `all-projects.png` 的项目行。用 `repeated-project-screens.ts` 生成 `extra-home-repeated-projects.png`、`extra-board-repeated-projects.png` 和 `extra-repeated-project-artifact-preview.png`，核对同名项目在各视图中的名称与归属。
