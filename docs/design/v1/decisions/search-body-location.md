# 全局搜索直接定位资料正文

从资料正文的结果直接阅读命中原句。全局搜索的摘要为第一个命中词保留空间，两侧上下文按列表宽度截断。选中行和正文使用对话查找的高亮色，不额外展开文内查找栏。

Markdown 和提取为 Markdown 的文档按搜索返回的字符范围取词，先核对预览原文中的片段，再定位渲染后的正文。仅在打开时滚动。文内查找接管高亮，返回时保留手动阅读位置。纯文本沿用文件预览的行定位。网页仍在隔离框架中显示，不注入脚本或改写原网页。只命中名称、片段已失效或预览缺失时不自动滚动。

对照 artifacts.png 和 all-projects-artifact-preview.png 的资料预览，以及 search-preview.md 的搜索布局。明暗主题增量见 extra-search-body-preview.png 和 extra-light-search-body-preview.png。来源、修改记录和关闭操作不变。
