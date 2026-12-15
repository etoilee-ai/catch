# 展开的工作过程保留连续工具批次与进展原序。

精简视图的外层工作过程、总次数和展开锚点不变；
展开后，每一段最长连续工具调用前显示静态「工具批次」标题，使用已记录的工具类型计数。
任何进展、思考或其他非工具记录都会中断批次，继续展示原文，不能把进展改写成摘要；文件写入记录是工具自己的结果，接在当前批次里并计入「写入 N 个文件」（2026-11-27）。
连续的不同工具类型仍是一批。没有工具的过程不增加工具标题。

对照 `all-projects-conversation.png`、`source/Conversations.dc.html` 与已批准的
`compact-conversation.md`、`transcript-scroll.md`。新标题沿用元信息字号、较淡文字、
中等字重及主题间距，没有新按钮或额外折叠层。原工具、原始调用、完整输出、复制和文件
引用继续在各自原节点；浅色与 900/720 窄窗不改变层级。

父版与本版使用相同设计样本和明确标记的浏览器控制样本比较：
`extra-conversation-readable-work.png`、`extra-conversation-compact-expanded.png`、
`extra-conversation-work-batches.png`、`extra-conversation-work-batches-full.png`、
`extra-conversation-work-batches-two-runs.png`、`extra-conversation-work-batches-900.png`、
`extra-conversation-work-batches-narrow.png` 及相应浅色版。控制样本只复用设计任务的文字，
用 5 次命令、进展、6 次命令、进展、3 次命令加 2 次读取验证三批和外层 14/2；
它不声明来自真实 native 会话。实际来源/归档/live 的差异保留，不为凑齐次数改写记录。

此次同时补齐原有行内阅读锚点的缺口：已有工具前方新增进展/批次首项时，记录一个当前
可见或有焦点的已挂载子项相对外层 row 的位移，只补偿内部变化。外层 row 的尺寸修正、
跟随最新、查找和提示词导航仍由原 virtualizer 管理；同路由、同窗口且无新输入意图时
才补偿，窗口变化或主动导航不使用旧位置。真实浏览器逐帧验证允许至多 1 CSS px 的
整数滚动取整差异。工具详情、原始调用、完整输出和焦点均保留 DOM 身份。
