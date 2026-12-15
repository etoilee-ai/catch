# 更新卡片集中展示版本，说明强调短标题

保留 NEW 徽标，卡片内不加小蓝点；采用常规浅描边，版本与状态比正文大一级，
当前版本放入卡片头部，以次要文字展示。下载、安装和重启仍沿用柔和强调按钮及原有状态反馈。
左栏的更新提示和设置的未读蓝点沿用 [app-updates.md](app-updates.md)，不受卡片调整影响。

卡片头部已说明目标版本，正文不再重复显示相同的开头版本标题，也不再加「更新内容」标题。
其他标题、代码和手动说明保留。模型生成每条的短标题与正文，渲染时只强调短标题，
不在前端猜关键词；条目之间加一档间距，全文仍可阅读，不默认截断或折叠。
提交与 PR 来源继续封存在发布记录中，不放入面向用户的说明。

对照 `settings.png`、`source/Settings.dc.html` 的设置样式及上述更新决定；真实引擎截图为
`extra-settings-release-notes-card-available.png`、`extra-settings-release-notes-card-downloaded.png`、
`extra-settings-release-notes-card-failed.png` 及各自浅色版；下载和安装进行中另有 `downloading`、`installing` 截图，
状态中同样保留目标版本。八条内容取自用户提供的 v0.1.11 说明，
截图使用 native updater stand-in；不表示执行了模型调用、下载或安装。
