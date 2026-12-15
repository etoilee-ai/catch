import { WindowDragRegion } from "../../shared/WindowDragRegion";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { useApi, errorDetail, failureSentence } from "../../api";
import {
  defineMessages,
  languageTags,
  type LocalePreference,
  useLocale,
  useLocaleSettings,
  useMessages,
} from "../../lib/i18n";
import { appVersionQuery } from "../../queries/app";
import { Button } from "../../shared/Button";
import { ReleaseNotes } from "./ReleaseNotes";
import { AppearanceSettings } from "./AppearanceSettings";
import { BackgroundArchiveSettings } from "../../widgets/BackgroundArchiveSettings";
import { TelemetrySettings } from "./TelemetrySettings";
import type { useAppUpdates } from "./useAppUpdates";
import "./SettingsPage.css";
import "./GeneralSettings.css";
import { ProblemText } from "../../widgets/ProblemText";

const messages = defineMessages(
  {
    general: "通用",
    language: "界面语言",
    followSystem: "跟随系统",
    chinese: "简体中文",
    english: "English",
    cannotSaveLanguage: "没能保存界面语言",
    softwareUpdate: "软件更新",
    versionHeading: "版本",
    version: (version: string) => `当前版本 v${version}`,
    cannotReadVersion: "读不到当前版本",
    check: "检查更新",
    checking: "正在检查更新…",
    upToDate: "已是最新版本",
    available: (version: string) => `v${version} 可用`,
    newVersion: "NEW",
    download: "重试下载",
    downloading: (version: string) => `正在下载更新 v${version}…`,
    downloaded: (version: string) => `v${version} 已下载`,
    downloadProgress: "下载进度",
    restartHint: "更新已在后台下载，重启后生效。",
    stoppedHint: "对话和同步已停止。可以重试，或退出并重新打开 Catch。",
    waitingHint: "安装前需要结束对话和同步。请稍后重试，或退出并重新打开 Catch。",
    exitUnconfirmed: "还无法确认对话和同步已结束，尚未安装更新。",
    install: "重启更新",
    installing: (version: string) => `正在安装并重启 v${version}…`,
    installed: (version: string) => `v${version} 已安装，重启后生效`,
    restart: "重启 Catch",
    cannotCheck: "没能检查更新",
    cannotDownload: "没能下载更新",
    cannotInstall: "没能安装更新",
    cannotRestart: "没能重启 Catch",
    retry: "重试",
  },
  {
    general: "General",
    language: "Interface language",
    followSystem: "Follow system",
    chinese: "简体中文",
    english: "English",
    cannotSaveLanguage: "Couldn't save the interface language",
    softwareUpdate: "Software Update",
    versionHeading: "Version",
    version: (version: string) => `Current version v${version}`,
    cannotReadVersion: "Couldn't read the current version",
    check: "Check for updates",
    checking: "Checking for updates…",
    upToDate: "You're up to date",
    available: (version: string) => `v${version} is available`,
    newVersion: "NEW",
    download: "Retry download",
    downloading: (version: string) => `Downloading update v${version}…`,
    downloaded: (version: string) => `v${version} downloaded`,
    downloadProgress: "Download progress",
    restartHint: "The update downloaded in the background. Restart to apply it.",
    stoppedHint: "Conversations and sync have stopped. Retry, or quit and reopen Catch.",
    waitingHint:
      "Conversations and sync must finish before installation. Retry shortly, or quit and reopen Catch.",
    exitUnconfirmed:
      "Could not confirm that conversations and sync have ended. The update has not been installed.",
    install: "Restart to update",
    installing: (version: string) => `Installing and restarting v${version}…`,
    installed: (version: string) => `v${version} installed. Restart to apply it.`,
    restart: "Restart Catch",
    cannotCheck: "Couldn't check for updates",
    cannotDownload: "Couldn't download the update",
    cannotInstall: "Couldn't install the update",
    cannotRestart: "Couldn't restart Catch",
    retry: "Retry",
  },
);

export function GeneralSettings({ updates }: { updates: ReturnType<typeof useAppUpdates> }) {
  const t = useMessages(messages);
  const locale = useLocale();
  const api = useApi();
  const version = useQuery(appVersionQuery(api));

  return (
    <div className="settings-page">
      <WindowDragRegion />
      <section className="settings-content" aria-labelledby="general-title">
        <h1 className="settings-title" id="general-title">
          {t.general}
        </h1>
        <LanguageSetting />
        <AppearanceSettings />
        <BackgroundArchiveSettings />
        <TelemetrySettings />
        {(updates.supported || version.data || version.isError) && (
          <h2 className="settings-subtitle">{updates.supported ? t.softwareUpdate : t.versionHeading}</h2>
        )}
        {!updates.supported && version.data && <p className="settings-intro">{t.version(version.data)}</p>}
        {version.isError && (
          <ProblemText
            className="settings-actions"
            role="alert"
            detail={errorDetail(version.error)}
            action={<Button onClick={() => void version.refetch()}>{t.retry}</Button>}
          >
            {failureSentence(t.cannotReadVersion, version.error, locale)}
          </ProblemText>
        )}
        {updates.supported && <UpdatePanel {...updates} currentVersion={version.data ?? undefined} />}
      </section>
    </div>
  );
}

function LanguageSetting() {
  const t = useMessages(messages);
  const locale = useLocale();
  const { preference, setPreference } = useLocaleSettings();
  const [problem, setProblem] = useState<{ preference: LocalePreference; error: unknown } | null>(null);

  function changeLanguage(next: LocalePreference) {
    try {
      setPreference(next);
      setProblem(null);
    } catch (error) {
      setProblem({ preference: next, error });
    }
  }

  return (
    <>
      <div className="settings-card language-card">
        <label className="settings-row">
          <span className="settings-row-main settings-row-name">{t.language}</span>
          <select
            className="language-select"
            value={preference}
            onChange={(event) => changeLanguage(event.currentTarget.value as LocalePreference)}
          >
            <option value="system">{t.followSystem}</option>
            <option value="zh" lang={languageTags.zh}>
              {t.chinese}
            </option>
            <option value="en" lang={languageTags.en}>
              {t.english}
            </option>
          </select>
        </label>
      </div>
      {problem && (
        <ProblemText
          className="settings-actions"
          role="alert"
          detail={errorDetail(problem.error)}
          action={<Button onClick={() => changeLanguage(problem.preference)}>{t.retry}</Button>}
        >
          {failureSentence(t.cannotSaveLanguage, problem.error, locale)}
        </ProblemText>
      )}
    </>
  );
}

function UpdatePanel({
  state,
  check,
  download,
  installAndRestart,
  currentVersion,
}: ReturnType<typeof useAppUpdates> & { currentVersion?: string }) {
  const t = useMessages(messages);
  const locale = useLocale();
  let status: string | undefined;
  let action: { label: string; onClick: () => void } | undefined;
  let problem: string | undefined;
  switch (state.kind) {
    case "idle":
    case "current":
    case "check-failed":
      if (state.kind === "current") status = t.upToDate;
      if (state.kind === "check-failed") problem = failureSentence(t.cannotCheck, state.failure, locale);
      action = { label: t.check, onClick: check };
      break;
    case "checking":
      status = t.checking;
      break;
    case "available":
      status = t.available(state.update.version);
      if (state.failure !== undefined) problem = failureSentence(t.cannotDownload, state.failure, locale);
      action = { label: t.download, onClick: download };
      break;
    case "downloading":
      status = t.downloading(state.update.version);
      break;
    case "confirming":
    case "downloaded":
      status = t.downloaded(state.update.version);
      if (state.kind === "downloaded" && state.failure !== undefined) {
        problem = state.exitUnconfirmed
          ? t.exitUnconfirmed
          : failureSentence(t.cannotInstall, state.failure, locale);
      }
      action = { label: t.install, onClick: installAndRestart };
      break;
    case "installing":
      status = t.installing(state.update.version);
      break;
    case "restart-required":
      status = t.installed(state.update.version);
      if (state.failure !== undefined) problem = failureSentence(t.cannotRestart, state.failure, locale);
      action = { label: t.restart, onClick: installAndRestart };
      break;
  }
  const notes = "update" in state ? state.update.notes : "";
  // A newer version waits for the person to act; download, install and restart share one weight.
  const waiting =
    state.kind === "available" || state.kind === "downloaded" || state.kind === "restart-required";

  return (
    <div className="settings-card update-card" data-pending={"update" in state || undefined}>
      <div className="settings-row">
        <div className="settings-row-main">
          <span className="settings-row-name update-status" role="status">
            {"update" in state && <span className="update-badge">{t.newVersion}</span>}
            {status}
          </span>
          {currentVersion && <span className="update-current">{t.version(currentVersion)}</span>}
          {state.kind === "downloaded" && state.failure === undefined && (
            <span className="settings-row-hint">{t.restartHint}</span>
          )}
          {(state.kind === "downloaded" || state.kind === "restart-required") &&
            state.failure !== undefined && (
              <span className="settings-row-hint">
                {state.backendStopped ? t.stoppedHint : t.waitingHint}
              </span>
            )}
          {problem && (
            <ProblemText
              className="settings-problem"
              role="alert"
              detail={"detail" in state ? state.detail : null}
            >
              {problem}
            </ProblemText>
          )}
          {state.kind === "downloading" && (
            <progress
              className="update-progress"
              aria-label={t.downloadProgress}
              value={state.progress ?? undefined}
            />
          )}
        </div>
        {action && (
          <Button variant={waiting ? "tonal" : "secondary"} onClick={action.onClick}>
            {action.label}
          </Button>
        )}
      </div>
      {notes && (
        <div className="settings-panel update-notes">
          <ReleaseNotes text={notes} version={"update" in state ? state.update.version : ""} />
        </div>
      )}
    </div>
  );
}
