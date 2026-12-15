import { errorDetail, errorMessage } from "../api";
import { useLocale } from "../lib/i18n";
import { ErrorState } from "../shared/states";
import { useCopyText } from "./ProblemText";
import { AfterSync, useExplainedBySync } from "./SyncFailure";

/**
 * A read that failed: what could not be read, why in the UI language, the failing system's own
 * words behind 「详情」, and a retry. A failure the page's sync recovery explains is left to it.
 */
export function ReadError({
  title,
  error,
  onRetry,
}: {
  title: string;
  error: unknown;
  onRetry: () => unknown;
}) {
  const locale = useLocale();
  const copy = useCopyText();
  if (useExplainedBySync(error)) return <AfterSync />;
  return (
    <ErrorState
      title={title}
      detail={errorMessage(error, locale)}
      technical={errorDetail(error)}
      onCopy={copy}
      onRetry={onRetry}
    />
  );
}
