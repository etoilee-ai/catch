import type { StoreFailure } from "@catch/bindings";

import { defineMessages, type Locale } from "../lib/i18n";

const messages = defineMessages(
  {
    locked: (path: string) => `另一个 Catch 进程正在写入 ${path}。等它结束后再试。`,
    newerSchema: (path: string, migration: string) =>
      `${path} 由更新版本的 Catch 写入（迁移 ${migration}）。请更新 Catch 后再打开。`,
    migrationChanged: (path: string, migration: string) =>
      `${path} 的记录与迁移 ${migration} 不一致。请改用写入这份数据的 Catch 版本。`,
    olderSchema: (path: string) => `${path} 需要升级。请打开 Catch 或运行 catch sync。`,
    missing: (path: string) => `${path} 还没有 Catch 数据。请打开 Catch 或运行 catch sync。`,
    damaged: (path: string) =>
      `${path} 已损坏或丢失。请使用 Catch 的恢复选项，或退出 Catch 后从自己的备份恢复。请保留 archive.db 和 settings.db。`,
    noBackup: (path: string) =>
      `${path} 里没有可用的自动备份。请退出 Catch 并从自己的备份恢复。请保留 archive.db 和 settings.db。`,
    recoveryChanged: "可恢复的内容已变化。请查看新的恢复方案，再作选择。",
    restart: "Catch 修复后无法打开索引。请退出并重新打开 Catch。",
    recoveryBlocked: (cause: string) => `Catch 没能完成索引修复。${cause}`,
    corrupt: "Catch 无法读取保存的数据。请重试；如果一直出错，请重新打开 Catch。",
    system: "Catch 读写自己的数据时出错。请重试；如果一直出错，请重新打开 Catch。",
    busy: "Catch 的数据正在被另一个进程写入（Catch 或 catch sync）。稍等片刻再试。",
    diskFull: "存放 Catch 数据的磁盘已满。请腾出一些空间后重试。",
  },
  {
    locked: (path) => `Another Catch process is writing to ${path}. Try again when it finishes.`,
    newerSchema: (path, migration) =>
      `A newer version of Catch wrote ${path} (migration ${migration}). Update Catch and open it again.`,
    migrationChanged: (path, migration) =>
      `The record in ${path} differs from migration ${migration}. Use the version of Catch that wrote this data.`,
    olderSchema: (path) => `${path} needs an upgrade. Open Catch or run catch sync.`,
    missing: (path) => `There is no Catch data at ${path} yet. Open Catch or run catch sync.`,
    damaged: (path) =>
      `${path} is damaged or missing. Use Catch’s recovery options, or quit Catch and restore from your own backup. Keep archive.db and settings.db.`,
    noBackup: (path) =>
      `There is no usable automatic backup in ${path}. Quit Catch and restore from your own backup. Keep archive.db and settings.db.`,
    recoveryChanged: "What Catch can recover has changed. Review the new offer and choose again.",
    restart: "Catch couldn’t reopen the index after repair. Quit and reopen Catch.",
    recoveryBlocked: (cause) => `Catch couldn’t finish repairing the index. ${cause}`,
    corrupt: "Catch couldn’t read the stored data. Try again; if it keeps failing, reopen Catch.",
    system: "Catch hit an error reading or writing its data. Try again; if it keeps failing, reopen Catch.",
    busy: "Another process (Catch or catch sync) is writing Catch’s data. Try again in a moment.",
    diskFull: "The disk that holds Catch’s data is full. Free up some space, then try again.",
  },
);

export function storeFailureText(reason: StoreFailure, locale: Locale): string {
  const t = messages[locale];
  switch (reason.code) {
    case "locked":
      return t.locked(reason.path);
    case "newer_schema":
      return t.newerSchema(reason.path, reason.migration);
    case "migration_changed":
      return t.migrationChanged(reason.path, reason.migration);
    case "older_schema":
      return t.olderSchema(reason.path);
    case "missing":
      return t.missing(reason.path);
    case "damaged":
      return t.damaged(reason.path);
    case "no_backup":
      return t.noBackup(reason.path);
    case "recovery_changed":
      return t.recoveryChanged;
    case "restart_required":
      return t.restart;
    case "recovery_blocked":
      return t.recoveryBlocked(storeFailureText(reason.cause, locale));
    case "corrupt":
      return t.corrupt;
    case "busy":
      return t.busy;
    case "disk_full":
      return t.diskFull;
    case "system":
      return t.system;
  }
  return reason satisfies never;
}

/** Whether the disk holding Catch's data is full, also when that is what stopped an index repair. */
export function storeFailureDiskFull(reason: StoreFailure): boolean {
  return (
    reason.code === "disk_full" || (reason.code === "recovery_blocked" && storeFailureDiskFull(reason.cause))
  );
}

/** The OS's or SQLite's own words behind a storage failure, for 「详情」. */
export function storeFailureDetail(reason: StoreFailure): string | null {
  switch (reason.code) {
    case "corrupt":
    case "disk_full":
    case "system":
      return reason.detail;
    case "recovery_blocked":
      return storeFailureDetail(reason.cause);
    default:
      return null;
  }
}
