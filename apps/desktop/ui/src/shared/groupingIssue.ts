import type { GroupingReason } from "../api";
import { defineMessages, useMessages } from "../lib/i18n";

const messages = defineMessages(
  {
    reasons: (reason: GroupingReason) =>
      ({
        read_failed: "暂时读不到目录或 Git 元数据",
        access_required: "需要文件夹访问权限",
        permission_denied: "访问被拒绝，归属待确认",
        missing: "找不到目录或 Git 元数据",
        invalid_git: "Git 元数据无效，归属待确认",
        missing_metadata: "空目录中未找到项目标识",
      })[reason],
  },
  {
    reasons: (reason) =>
      ({
        read_failed: "Directory or Git metadata temporarily unreadable",
        access_required: "Folder access needed",
        permission_denied: "Access denied; grouping pending",
        missing: "Directory or Git metadata not found",
        invalid_git: "Invalid Git metadata; grouping pending",
        missing_metadata: "No project metadata in empty directory",
      })[reason],
  },
);

export function useGroupingReason() {
  return useMessages(messages).reasons;
}
