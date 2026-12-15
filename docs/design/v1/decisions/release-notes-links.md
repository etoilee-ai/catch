# 更新说明只展示面向用户的摘要

自动生成的说明在 GitHub Release 与应用内更新面板使用同一份 Markdown，只展示版本与摘要，
不附跳转到代码的 GitHub compare 链接。提交及 PR 来源保留在发布封存记录中供核对。
设置 → 通用仍支持手动更新说明中的 HTTP/HTTPS 链接，使用现有 Markdown
链接的颜色、焦点和样式，经 shell 的系统浏览器接口打开；其他协议仍只显示文本。

软件更新卡片与下载、安装的操作层级沿用 [app-updates.md](app-updates.md)。打开失败时
保留说明和链接，在说明之后显示失败与重试指引，系统原文收进默认折叠的「详情」；再次点击
可重试，后一次打开的结果替代前一次失败。

对照 `settings.png`、`source/Settings.dc.html` 的设置样式及通用页已有决定，新增截图为
`extra-settings-release-notes-links.png`、`extra-settings-release-notes-link-failed.png` 及各自浅色版。
