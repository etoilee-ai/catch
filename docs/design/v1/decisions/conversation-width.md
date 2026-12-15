# 会话正文随面板宽度伸缩

窗口变大后会话正文保持原宽，右侧留下大块空白。

项目页的会话时间线使用面板扣除现有左右内边距后的全部宽度，取消原稿
`Conversations.dc.html` 的 640px 正文宽度上限。消息、工具过程和资料卡片随时间线伸缩；
普通分栏、专注模式和连接 Agent 后的会话使用同一规则。窄窗口仍按可用宽度换行，
不产生页面横向滚动。

设计对照：`all-projects-conversation.png` 与 `project.png`。真实引擎截图为
`extra-conversation-fluid-standard.png`、`extra-conversation-fluid-wide.png`、
`extra-conversation-fluid-focused.png`、`extra-conversation-fluid-connected.png` 和
`extra-conversation-fluid-narrow.png`；宽窗另有浅色版本。
