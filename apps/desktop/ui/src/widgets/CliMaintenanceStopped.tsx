import { errorDetail } from "../api";
import { useMessages } from "../lib/i18n";
import { Button } from "../shared/Button";
import { ProblemText } from "./ProblemText";
import { cliInstallMessages } from "./cli-install-messages";

export function CliMaintenanceStopped({ error, onCopy }: { error: unknown; onCopy?: () => void }) {
  const t = useMessages(cliInstallMessages);
  return (
    <>
      <h3>{t.paused}</h3>
      <ProblemText role="alert" detail={errorDetail(error)}>
        {t.exitUnconfirmed}
      </ProblemText>
      {onCopy && (
        <Button variant="ghost" onClick={onCopy}>
          {t.copy}
        </Button>
      )}
    </>
  );
}
