import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { useApi, errorDetail, failureSentence } from "../../api";
import type { TelemetryStream } from "../../api";
import { defineMessages, useLocale, useMessages } from "../../lib/i18n";
import { telemetryKeys, telemetrySettingsQuery } from "../../queries/telemetry";
import { Button } from "../../shared/Button";
import { SkeletonRows } from "../../shared/states";
import { ProblemText } from "../../widgets/ProblemText";
import { ReadError } from "../../widgets/ReadError";

const messages = defineMessages(
  {
    title: "诊断与使用统计",
    diagnostics: "上传错误诊断",
    diagnosticsHint: "出错时发送错误代码和 Catch 的版本，帮助我们找到并修复问题。",
    usage: "发送使用情况统计",
    usageHint: "发送用到了哪些功能、用了多少次，帮助我们决定先改进什么。",
    whatIsSent:
      "两项默认关闭。开启后只发送固定的代码、类别和计数等信息，不发送对话、提示词、文件名、路径、项目名或搜索词。数据发往 PostHog，不保存 IP 地址。关闭后，还没发出的记录会立即删除。",
    diagnosticId: "诊断编号",
    diagnosticIdHint: "仅在私下联系支持人员时提供此编号，方便查找已上报的错误。",
    notReporting: "这个版本的 Catch 不发送诊断和使用统计。",
    reading: "正在读取诊断与使用统计设置",
    cannotRead: "没能读取诊断与使用统计设置",
    saving: "正在保存。如果正在上传，会等这次上传结束。",
    cannotSave: "没能保存",
    retry: "重试",
  },
  {
    title: "Diagnostics and usage statistics",
    diagnostics: "Upload error diagnostics",
    diagnosticsHint:
      "When something fails, send its error code and Catch's version so we can find and fix it.",
    usage: "Send usage statistics",
    usageHint: "Send which features are used and how often, so we know what to improve first.",
    whatIsSent:
      "Both are off by default. Reports contain fixed codes, categories and counts. They exclude conversations, prompts, file names, paths, project names and search terms. Data goes to PostHog, which does not keep IP addresses. Turning one off deletes its unsent records at once.",
    diagnosticId: "Diagnostic ID",
    diagnosticIdHint: "Share this ID privately with support to locate reports from this computer.",
    notReporting: "This version of Catch sends no diagnostics or usage statistics.",
    reading: "Reading diagnostics and usage settings",
    cannotRead: "Couldn't read the diagnostics and usage settings",
    saving: "Saving. If an upload is under way, this waits for it to finish.",
    cannotSave: "Couldn't save",
    retry: "Retry",
  },
);

/** The two switches of ADR-0009 §3 and the diagnostic ID a user can quote. */
export function TelemetrySettings() {
  const t = useMessages(messages);
  const locale = useLocale();
  const api = useApi();
  const client = useQueryClient();
  const settings = useQuery(telemetrySettingsQuery(api));
  const save = useMutation({
    mutationFn: ({ stream, on }: { stream: TelemetryStream; on: boolean }) => api.setTelemetry(stream, on),
    onSuccess: (saved) => client.setQueryData(telemetryKeys.settings, saved),
    // A save that failed partway may have changed part of it; show what is stored.
    onError: () => void client.invalidateQueries({ queryKey: telemetryKeys.settings }),
  });

  const data = settings.data;
  const rows: { stream: TelemetryStream; name: string; hint: string }[] = [
    { stream: "diagnostics", name: t.diagnostics, hint: t.diagnosticsHint },
    { stream: "usage", name: t.usage, hint: t.usageHint },
  ];

  return (
    <>
      <h2 className="settings-subtitle">{t.title}</h2>
      {settings.isPending && <SkeletonRows count={2} label={t.reading} />}
      {settings.isError && (
        <ReadError title={t.cannotRead} error={settings.error} onRetry={() => settings.refetch()} />
      )}
      {data === null && <p className="settings-intro">{t.notReporting}</p>}
      {data && (
        <>
          <div className="settings-card telemetry-card">
            {rows.map(({ stream, name, hint }) => (
              <label className="settings-row" key={stream}>
                <span className="settings-row-main">
                  <span className="settings-row-name">{name}</span>
                  <span className="settings-row-hint">{hint}</span>
                </span>
                <input
                  className="telemetry-switch"
                  type="checkbox"
                  checked={data[stream]}
                  disabled={save.isPending}
                  onChange={(event) => save.mutate({ stream, on: event.currentTarget.checked })}
                />
              </label>
            ))}
            {data.diagnostic_id !== null && (
              <div className="settings-row">
                <span className="settings-row-main">
                  <span className="settings-row-name">{t.diagnosticId}</span>
                  <span className="settings-row-hint">{t.diagnosticIdHint}</span>
                </span>
                <span className="settings-meta telemetry-id">{data.diagnostic_id}</span>
              </div>
            )}
          </div>
          <p className="settings-hint">{t.whatIsSent}</p>
          {save.isPending && (
            <p className="settings-note" role="status">
              {t.saving}
            </p>
          )}
          {save.isError && (
            <ProblemText
              className="settings-actions"
              role="alert"
              detail={errorDetail(save.error)}
              action={<Button onClick={() => save.mutate(save.variables)}>{t.retry}</Button>}
            >
              {failureSentence(t.cannotSave, save.error, locale)}
            </ProblemText>
          )}
        </>
      )}
    </>
  );
}
