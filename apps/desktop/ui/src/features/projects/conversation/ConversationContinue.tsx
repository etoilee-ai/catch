import { useMessages } from "../../../lib/i18n";
import { SplitButton } from "../../../shared/SplitButton";
import { useAgentName } from "../../../widgets/agents";
import { cliUpdateMessages } from "./cli-update-messages";
import { messages } from "./messages";
import type { useChatConnection } from "./useChatConnection";

export function ConversationContinue({
  agent,
  connection,
  connected,
  currentId,
  archivedOnly,
  disabled,
  subdued,
  onContinue,
  onCopy,
  onClose,
}: {
  agent: string;
  connection: ReturnType<typeof useChatConnection>;
  connected: boolean;
  currentId: string;
  archivedOnly: boolean;
  disabled: boolean;
  subdued: boolean;
  onContinue: () => void;
  onCopy: () => void;
  onClose?: () => void;
}) {
  const t = useMessages(messages);
  const update = useMessages(cliUpdateMessages);
  const name = useAgentName()(agent);
  const { opening, choosingDirectory } = connection;
  return (
    <SplitButton
      label={opening ? t.connecting : t.continue}
      menuOnly={connected}
      subdued={subdued}
      disabled={disabled || connection.cliUpdate}
      onClick={onContinue}
      menuLabel={t.moreWays}
      actions={[
        {
          label: t.switchAgent,
          onSelect: () => connection.startHandoff("switch"),
          disabled: !currentId || opening || choosingDirectory,
        },
        ...(!connected && !archivedOnly
          ? [
              {
                label: update.checkTitle(name),
                onSelect: connection.showCliUpdate,
                disabled: !currentId || opening || choosingDirectory || connection.cliUpdate,
              },
            ]
          : []),
        // Keep copy reachable by arrows while another copy runs; the copy action guards repeats.
        { label: t.copyContext, disabled: !currentId, onSelect: onCopy },
        ...(onClose ? [{ label: t.close, onSelect: onClose }] : []),
      ]}
    />
  );
}
