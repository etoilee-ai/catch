# 对话按钮显示完成反馈，辅助操作保持轻量。

四种操作的反馈如下。

- 原始工具调用复制成功后，文字按钮显示勾号与「已复制（脱敏）」。复制中暂时禁用；再次复制失败时清除上次的完成反馈，显示失败原因。
- 「接着做」的 ▾ 支持上下键展开、移动焦点，Home／End 到首尾并跳过禁用项；选择、Esc 关闭后返回 ▾，Tab／Shift+Tab 关闭后继续页面导航。修饰键和输入法候选键保留原生行为，鼠标操作及渐变主按钮层级沿用原设计。
- 会话位置选择器返回有效目录后，当前操作显示「正在保存…」。取消选择不进入保存阶段；恢复默认位置使用同样的反馈，结束或失败后恢复操作。
- 对话内查找的上下结果使用轻量图标按钮，关闭沿用现有 × 控件，保留名称、禁用状态和查找行为；窄栏为输入框留出更多宽度。

见 `extra-buttons-split-menu.png`、`extra-buttons-invocation-copied.png`、`extra-buttons-source-saving.png`、`extra-buttons-conversation-find.png` 及浅色版。其余层级沿用 [primary-actions.md](primary-actions.md)。
