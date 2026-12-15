import { useMutation } from "@tanstack/react-query";
import { errorDetail, errorMessage, useApi } from "../api";
import { defineMessages, useLocale, useMessages } from "../lib/i18n";
import { Button } from "../shared/Button";
import { PlainFilePreview, type PlainFilePreviewProps } from "../shared/PlainFilePreview";
import "./FileTextPreview.css";
import { ProblemText } from "./ProblemText";

const messages = defineMessages(
  { copy: "复制预览内容", copied: "已复制预览内容" },
  { copy: "Copy preview text", copied: "Preview text copied" },
);

export function FileTextPreview(props: PlainFilePreviewProps) {
  const api = useApi();
  const locale = useLocale();
  const t = useMessages(messages);
  const copy = useMutation({ mutationFn: (text: string) => api.copyText(text) });
  const current = copy.variables === props.text;
  return (
    <div className="file-text-preview">
      <div className="file-text-actions">
        <Button small variant="ghost" pending={copy.isPending} onClick={() => copy.mutate(props.text)}>
          {t.copy}
        </Button>
        <span aria-live="polite">{current && copy.isSuccess ? t.copied : ""}</span>
      </div>
      {current && copy.isError && (
        <ProblemText className="file-text-error" role="alert" detail={errorDetail(copy.error)}>
          {errorMessage(copy.error, locale)}
        </ProblemText>
      )}
      <PlainFilePreview {...props} />
    </div>
  );
}
