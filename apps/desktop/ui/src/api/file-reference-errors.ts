import type { ChatFileIssue } from "./chat-api";
import { defineMessages, type Locale } from "../lib/i18n";

const messages = defineMessages(
  {
    scope_changed: "会话位置已改变。重新打开会话后再试。",
    reference_changed: "这条消息的文件引用已改变。刷新会话后再试。",
    history_unavailable: "无法核对原会话。重新打开历史记录后再试。",
    excluded_conversation: "这个会话已排除，无法读取引用的文件。请在设置中检查排除目录。",
    invalid_reference: "无法识别这个文件引用。请核对原始路径和行号。",
    missing_directory: "会话目录不存在或无法读取。请恢复目录后再试。",
    outside_scope: "文件引用超出这个会话的预览范围。请在原项目中查看。",
    ambiguous: "多个文件符合这个引用。请在原项目中核对完整路径。",
    search_limit: "文件查找达到限制，无法确认唯一结果。请使用完整路径。",
    not_found_in_search: "本次查找未定位到引用的文件。请核对会话目录内的完整路径后重试。",
    missing_file: "引用的文件已不存在。请在原项目中核对路径。",
    not_file: "这个引用不是普通文件，无法预览。请在原项目中查看。",
    non_text: "文件不是可预览的 UTF-8 文本。请在原项目中查看。",
    unsupported_image: "这个临时文件不是支持的 PNG、JPEG、WebP 或 GIF 图片。请在原会话中核对文件。",
    malformed_image: "图片文件不完整或已损坏。请在原会话中重新生成后重试。",
    image_too_large: "图片超过安全预览的大小或像素限制。请在原会话中缩小图片后重试。",
    read_failed: "读取文件失败。请检查文件权限后重试。",
  },
  {
    scope_changed: "The conversation location changed. Reopen the conversation and try again.",
    reference_changed: "This message’s file reference changed. Refresh the conversation and try again.",
    history_unavailable: "The original conversation could not be verified. Reopen its history and try again.",
    excluded_conversation:
      "This conversation is excluded. Check excluded directories in Settings before reading its files.",
    invalid_reference:
      "This file reference could not be recognized. Check its original path and line number.",
    missing_directory: "The conversation directory is missing or unreadable. Restore it and try again.",
    outside_scope:
      "This file reference is outside the conversation’s preview scope. View it in the original project.",
    ambiguous: "Several files match this reference. Check the full path in the original project.",
    search_limit: "File discovery reached its limit and could not confirm a unique result. Use a full path.",
    not_found_in_search:
      "This search did not locate the referenced file. Check its full path within the conversation directory and try again.",
    missing_file: "The referenced file no longer exists. Check its path in the original project.",
    not_file: "This reference is not a regular file. View it in the original project.",
    non_text: "This file is not UTF-8 text that Catch can preview. View it in the original project.",
    unsupported_image:
      "This temporary file is not a supported PNG, JPEG, WebP or GIF image. Check it in the original conversation.",
    malformed_image:
      "The image is incomplete or damaged. Regenerate it in the original conversation and try again.",
    image_too_large:
      "The image exceeds the safe size or pixel limit. Reduce it in the original conversation and try again.",
    read_failed: "Could not read the file. Check file permissions and try again.",
  },
);

export function fileReferenceError(issue: ChatFileIssue, locale: Locale): string {
  return messages[locale][issue.code];
}
