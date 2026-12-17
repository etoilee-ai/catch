# 官网设计

[官网](https://etoilee-ai.github.io/catch/)的中英文首页沿用深色星空和蓝紫色流光。V4 以「海报工坊」
为例，展示昨天用 Claude Code 确定登录时机，今天用 Codex 修改首页按钮的过程。
`approved.html` 是初版设计存档，不参与构建。

仓库的中英文 README 使用 `wordmark-light.png` 和 `wordmark-dark.png` 适配浅色和深色主题。
`handoff-*.webp` 取自[官网的示例截图](../../../apps/website/public/screens)，叠加原话和引用。
窄屏使用 `-mobile.webp`，保留搜索结果和 Codex 的引用。更新时请同步两种语言和两种尺寸。

## 演示与阅读顺序

- 首屏展示 Catch 桌面端。可切换搜索、会话和文件画面，点击放大查看。手机优先展示局部画面，放大后可看全图。
- 首屏主按钮用于下载，次按钮打开三步演示。可暂停、前后翻页和重播。浏览器开启减少动态效果时只手动翻页。
- 试搜「开始制作」，可以找到项目文档、Codex 后续对话和 Claude Code 原话。按方向键选择结果，按回车查看。
- 首屏引用、搜索结果和 Agent 接力示例指向同一份原话。点「首次下载.md · 第 11 行」核对当时的决定，再跳到相关文档。
- Skill 指南提供示例提问和对应语言的 README 链接。本地会话库一节说明文件归属和 Agent 可能发送给模型的内容。
- 常见问题按需展开，覆盖会话来源、导出、访问范围、按行溯源和下载。
- 演示只用标明为示例的虚构项目。网页不读取本机历史，不运行 Agent，也不发送统计。

## 下载与适配

导航、首屏和页尾提供下载。仅在有可靠芯片信息时直达 Mac 安装包，否则让用户选择
Apple Silicon 或 Intel。手机、无法识别系统或禁用脚本时，使用页内列表。
缺少 Windows 安装包时明确说明，不引用旧版。未配置版本时提供源码和样例入口。

部署和测试见[官网说明](../../../apps/website/README.md)。对照中英文桌面和手机页面时，
检查标题换行、截图语言和裁切、演示控制、引用回跳、搜索、隐私说明、安装包选择和切换语言后的页面位置。

## 更多工具

- 中英文首页的「更多工具」链接跳到下载区和页脚之间的 `#tools`。宽屏显示三个图标，
  中等宽度优先为下载文案留空间。手机从导航菜单进入，切换语言保留当前位置。
- Agent Doctor、OpenHoot 和 HeyDeer 在宽屏横向排列，在窄屏改为单列。
  卡片下方说明 Catch 如何使用 Agent CLI Maintenance SDK 检查和更新 CLI。
- 前两张卡和 SDK 链接指向公开仓库。HeyDeer 直接链接官网，不附跟踪参数。
  产品图标和像素插画取自 [Agent Doctor](https://github.com/etoilee-ai/agent-cli-maintenance)
  的网站，随站点本地提供，见 [MIT 许可](../../../apps/website/public/tools/LICENSE.txt)。
