import { useMutation } from "@tanstack/react-query";
import { useEffect } from "react";

import { useApi, errorDetail, failureSentence } from "../../api";
import { useLocale, useMessages } from "../../lib/i18n";
import { CopyButton } from "../../shared/CopyButton";
import { PaneClose } from "../../shared/PaneClose";
import { SkeletonRows } from "../../shared/states";
import { ProblemText } from "../../widgets/ProblemText";
import { messages } from "./messages";
import { ReadError } from "../../widgets/ReadError";

/** The full diagnostics stay readable beside their local copy action (ADR-0005 §2). */
export function Diagnostics({ onClose }: { onClose: () => void }) {
  const api = useApi();
  const t = useMessages(messages);
  const locale = useLocale();
  // Written when asked for and then kept: a mutation, not a query, so new data does not replace the
  // text the user is reading before they copy it (ADR-0005 §2).
  const diagnostics = useMutation({ mutationFn: () => api.diagnostics() });
  const { mutate: write } = diagnostics;
  // Each opening writes the text once; it describes the moment the user opened it.
  useEffect(() => write(), [write]);

  return (
    <section className="diagnostics" aria-labelledby="diagnostics-title">
      <div className="settings-heading">
        <h3 id="diagnostics-title" className="settings-subtitle">
          {t.diagnostics}
        </h3>
        <PaneClose label={t.closeDiagnostics} onClose={onClose} />
      </div>
      <p className="settings-hint">{t.diagnosticsHint}</p>
      {(diagnostics.isIdle || diagnostics.isPending) && (
        <SkeletonRows count={2} label={t.readingDiagnostics} />
      )}
      {diagnostics.isError && (
        <ReadError title={t.cannotReadDiagnostics} error={diagnostics.error} onRetry={() => write()} />
      )}
      {diagnostics.data !== undefined && (
        <div className="diagnostics-content">
          <pre className="diagnostics-text">{diagnostics.data}</pre>
          <div className="diagnostics-copy">
            <CopyButton
              showLabel
              text={diagnostics.data}
              label={t.copyDiagnostics}
              onCopy={api.copyText}
              renderFailure={(error) => (
                <ProblemText as="div" detail={errorDetail(error)}>
                  {failureSentence(t.cannotCopy, error, locale)}
                </ProblemText>
              )}
            />
          </div>
        </div>
      )}
    </section>
  );
}
