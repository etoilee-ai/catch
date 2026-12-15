# 会话库代码块和专注阅读

本页补充[扫读和查找](markdown-scan-and-return.md)及[正文匹配项](markdown-sidebar-results.md)。沿用 all-projects-conversation.png 的字号、图标和角色层级。

- 仅在 Markdown 会话库中显示代码块工具栏。标明语言，未标注时显示「代码」。使用文件列表切换为窄窗的同一断点，初始窄窗自动换行，宽窗可横向滚动。每个代码块独立切换，用户的显式选择优先。
- 「复制代码」使用 Markdown 解析器给出的代码正文，保留缩进和代码中的换行。视觉换行、语法高亮和工具栏不会进入剪贴板。复制失败可以原地重试。匹配项和会话目录忽略工具栏文字。
- 在查找旁点「专注阅读」收起文件列表、目录和续读提示。保留查找和退出入口，有多轮提问时可按轮次前后跳转。标题在过窄窗口让位给操作。专注期间正文保持原列宽，工作过程的开合不变。
- 按 Esc 或点「退出专注」恢复原有面板选择并保留当前阅读位置。打开查找时 Esc 先收起匹配列表或关闭查找。切换模式只影响当前阅读界面，归档、书签格式和其他 Markdown 预览保持不变。
- 对照见 library-message-group-screens.ts 的明暗主题截图、library-message-groups.spec.ts 的 reader-focus.png，以及 library-focus.spec.ts 的窄窗代码、剪贴板失败重试和键盘操作。
