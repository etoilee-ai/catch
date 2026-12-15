import { useCallback, useRef, useState } from "react";
import { useApi, errorDetail, failureSentence } from "../api";
import { defineMessages, useLocale, useMessages } from "../lib/i18n";
import { ProblemText } from "./ProblemText";

const messages = defineMessages({ cannotOpen: "没能打开链接" }, { cannotOpen: "Couldn't open the link" });
type LinkProblem = { error: unknown } | null;

/** Each press starts its own navigation; only the latest request owns the feedback. */
export function useExternalLink() {
  const api = useApi();
  const latest = useRef(0);
  const [problem, setProblem] = useState<LinkProblem>(null);
  const openLink = useCallback(
    (url: string) => {
      const request = ++latest.current;
      setProblem(null);
      void api.openExternalUrl(url).catch((error: unknown) => {
        if (request === latest.current) setProblem({ error });
      });
    },
    [api],
  );
  return { openLink, problem };
}

export function ExternalLinkProblem({ problem, className }: { problem: LinkProblem; className?: string }) {
  const t = useMessages(messages);
  const locale = useLocale();
  return problem === null ? null : (
    <ProblemText className={className} role="alert" detail={errorDetail(problem.error)}>
      {failureSentence(t.cannotOpen, problem.error, locale)}
    </ProblemText>
  );
}
