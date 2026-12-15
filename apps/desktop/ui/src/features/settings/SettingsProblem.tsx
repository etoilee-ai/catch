import type { ReactNode } from "react";

import { errorDetail, failureSentence } from "../../api";
import { useLocale } from "../../lib/i18n";
import { ProblemText } from "../../widgets/ProblemText";
import { useExplainedBySync } from "../../widgets/SyncFailure";

/**
 * A failure in a settings card: what `failed` and why (or a finished `text`), beside its action (a retry) when there is
 * one, with 「详情」 right after the sentence and the failing system's own words opening below the row,
 * so the row stays one line. A failed `read` the page's sync recovery explains says nothing more: the
 * section's own read already defers to it. A failed action always says so, as only it reports that.
 */
export function SettingsProblem({
  error,
  read = false,
  children,
  ...sentence
}: ({ failed: string } | { text: string }) & {
  error: unknown;
  /** A read rather than an action the user asked for. */
  read?: boolean;
  children?: ReactNode;
}) {
  const locale = useLocale();
  const explained = useExplainedBySync(error);
  if (read && explained) return null;
  const text = "text" in sentence ? sentence.text : failureSentence(sentence.failed, error, locale);
  return children === undefined ? (
    <ProblemText className="settings-problem" role="alert" detail={errorDetail(error)}>
      {text}
    </ProblemText>
  ) : (
    <ProblemText
      as="div"
      className="settings-actions"
      role="alert"
      detail={errorDetail(error)}
      action={children}
    >
      <span className="settings-problem">{text}</span>
    </ProblemText>
  );
}
