# 工具返回的图片随调用展开。

工具图片属于原工具输出：完整和精简视图中，成功调用默认折叠，只有展开所属调用后才读取和显示缩略图。精简视图的工作过程展开后先显示各次工具调用，图片仍随各自调用折叠。「只看我说的」不混入工具图片。用户自己发送的图片继续跟随原消息显示。

展开后工具图片使用紧凑缩略图（主题上限 120 × 72），多张图片在同一工具内排列；点击仍可查看原图，关闭和 Esc 回到缩略图，收起工具会隐藏图片。工具摘要说明操作与文件名，不为图片增加独立的 Agent 消息行。并行或乱序返回的图片通过显式工具身份归到对应调用，不依赖相邻位置。

文字和未知输出块保留在原工具里。图片字节只从本机原记录按需读取，不进入归档。对照截图为 `extra-conversation-tool-image-collapsed.png`、`extra-conversation-tool-image.png`、`extra-conversation-tool-image-viewer.png`、`extra-conversation-parallel-tool-images.png` 及对应 `extra-light-*`。原图查看器沿用现有设计。
