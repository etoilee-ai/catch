import { errorDetail, errorMessage } from "../../../api";
import { useLocale } from "../../../lib/i18n";
import { ProblemText } from "../../../widgets/ProblemText";

/**
 * Why an action in the conversation failed, in the UI language, then the failing system's own
 * words behind 「详情」. `failure` holds the rejection itself, or the UI's own words as a string.
 */
export function ActionFailure({ failure }: { failure: { error: unknown } | null }) {
  const locale = useLocale();
  if (failure === null) return null;
  return (
    <ProblemText role="alert" detail={errorDetail(failure.error)}>
      {errorMessage(failure.error, locale)}
    </ProblemText>
  );
}
