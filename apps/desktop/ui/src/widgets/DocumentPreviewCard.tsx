import type { Api } from "../api";
import { defineMessages, languageTags, useLocale, useMessages } from "../lib/i18n";
import { Button } from "../shared/Button";
import { fileName } from "../shared/files";
import { previewMessages } from "./artifactPreviewMessages";
import "./DocumentPreviewCard.css";

type Failure = Extract<Awaited<ReturnType<Api["previewArtifact"]>>, { kind: "document_unavailable" }>;

const messages = defineMessages(
  {
    size: "文件大小",
    modified: "修改时间",
    unknown: "无法获取",
    bytes: (value: string) => `${value} 字节`,
    encrypted: "文件受密码保护，请在默认应用中打开。",
    needs_ocr: "文件含有无法提取文字的页面，这里暂不支持文字识别。",
    no_text: "文件中没有可提取的文字。",
    too_large: "文件或展开后的内容超过预览限制。",
    timed_out: "转换耗时过长，已停止等待预览。",
    busy: "另一份文档仍在转换，稍后可以重试。",
    conversion_failed: "无法转换这份文档，请在默认应用中查看。",
    retry: "重试预览",
  },
  {
    size: "File size",
    modified: "Modified",
    unknown: "Unavailable",
    bytes: (value) => `${value} bytes`,
    encrypted: "This file is password protected. Open it in its default app.",
    needs_ocr: "Some pages have no extractable text. Text recognition is not supported here.",
    no_text: "This file has no extractable text.",
    too_large: "The file or its expanded content exceeds the preview limit.",
    timed_out: "Conversion took too long. The preview stopped waiting.",
    busy: "Another document is still converting. Try again shortly.",
    conversion_failed: "This document could not be converted. View it in its default app.",
    retry: "Retry preview",
  },
);

export function DocumentPreviewCard({
  path,
  failure,
  canOpen,
  onOpen,
  onRetry,
}: {
  path: string;
  failure: Failure;
  canOpen: boolean;
  onOpen: () => void;
  onRetry: () => void;
}) {
  const t = useMessages(messages);
  const common = useMessages(previewMessages);
  const locale = useLocale();
  const tag = languageTags[locale];
  const modified =
    failure.modified_at === null
      ? t.unknown
      : new Intl.DateTimeFormat(tag, { dateStyle: "medium", timeStyle: "short" }).format(failure.modified_at);
  return (
    <div className="document-preview-card">
      <strong>{fileName(path)}</strong>
      <dl>
        <dt>{t.size}</dt>
        <dd>
          {failure.size_bytes === null
            ? t.unknown
            : t.bytes(new Intl.NumberFormat(tag).format(failure.size_bytes))}
        </dd>
        <dt>{t.modified}</dt>
        <dd>{modified}</dd>
      </dl>
      <p role="status">{t[failure.reason]}</p>
      <div className="document-preview-actions">
        <Button disabled={!canOpen} onClick={onOpen}>
          {common.openDefault}
        </Button>
        {(failure.reason === "busy" ||
          failure.reason === "timed_out" ||
          failure.reason === "conversion_failed") && (
          <Button variant="ghost" onClick={onRetry}>
            {t.retry}
          </Button>
        )}
      </div>
    </div>
  );
}
