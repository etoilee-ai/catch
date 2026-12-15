import { defineMessages } from "../../../lib/i18n";

export const fileReferenceMessages = defineMessages(
  {
    current: "当前文件",
    close: "关闭文件预览",
    loading: "正在读取文件",
    failed: "无法预览文件",
    copy: "复制完整路径",
    copied: "已复制完整路径",
    position: (line: number, column: number | null) =>
      column === null ? `第 ${line} 行` : `第 ${line} 行，第 ${column} 列`,
    outside_preview: "引用位置超出了本次预览范围。",
    outside_file: "当前文件没有引用的行号。",
    outside_line: "当前行没有引用的列号。",
    truncated: "文件较大，本次仅显示开头部分。",
    image: "当前截图",
    imageFailed: "图片无法显示。请重试，或在原会话中重新生成截图。",
  },
  {
    current: "Current file",
    close: "Close file preview",
    loading: "Reading file",
    failed: "Could not preview file",
    copy: "Copy full path",
    copied: "Full path copied",
    position: (line, column) => (column === null ? `Line ${line}` : `Line ${line}, column ${column}`),
    outside_preview: "The reference is outside this preview.",
    outside_file: "The referenced line is absent from the current file.",
    outside_line: "The referenced column is absent from the current line.",
    truncated: "This preview shows only the beginning of the large file.",
    image: "Current screenshot",
    imageFailed:
      "The image could not be displayed. Retry or regenerate the screenshot in the original conversation.",
  },
);
