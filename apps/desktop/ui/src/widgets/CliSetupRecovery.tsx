import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { isExitUnconfirmed, useApi } from "../api";
import { useMessages } from "../lib/i18n";
import { cliInstallQuery } from "../queries/chat";
import { SkeletonBlock } from "../shared/states";
import { cliInstallMessages } from "./cli-install-messages";
import { CliInstallRecovery, CliInstallStopped } from "./CliInstallRecovery";
import { useReadView } from "./ReadView";

/** Other adapters retain their existing setup flow until they declare a reviewed installer. */
export function CliSetupRecovery({
  agent,
  onReady,
  onCopy,
  fallback,
}: {
  agent: string;
  onReady: () => Promise<void>;
  onCopy?: () => void;
  fallback: ReactNode;
}) {
  const api = useApi();
  const t = useMessages(cliInstallMessages);
  const query = useQuery(cliInstallQuery(api, agent));
  const view = useReadView(query, {
    title: t.readFailed,
    reading: <SkeletonBlock shape="line" label={t.reading} />,
  });
  if (isExitUnconfirmed(query.error)) return <CliInstallStopped error={query.error} onCopy={onCopy} />;
  if (!view.ready) return view.shown;
  return view.data.publisher ? (
    <CliInstallRecovery conversation agent={agent} onReady={onReady} onCopy={onCopy} />
  ) : (
    fallback
  );
}
