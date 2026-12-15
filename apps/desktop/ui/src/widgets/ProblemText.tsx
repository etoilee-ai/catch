import type { ComponentProps } from "react";

import { useApi } from "../api";
import { ErrorState, WithDetails } from "../shared/states";

/** The app's clipboard, for copying the failing system's words out of 「详情」. */
export function useCopyText(): (text: string) => Promise<void> {
  const api = useApi();
  return (text) => api.copyText(text);
}

/** A sentence about a failure with the failing system's own words behind 「详情」, copyable. */
export function ProblemText(props: Omit<ComponentProps<typeof WithDetails>, "onCopy">) {
  const copy = useCopyText();
  return <WithDetails {...props} onCopy={copy} />;
}

/** An ErrorState whose 「详情」 can be copied, for failures that are not a plain read. */
export function CopyableErrorState(props: Omit<ComponentProps<typeof ErrorState>, "onCopy">) {
  const copy = useCopyText();
  return <ErrorState {...props} onCopy={copy} />;
}
