import { useMessages } from "../../lib/i18n";
import { Icon } from "../../shared/Icon";
import { messages } from "./messages";

export function PromptPin({
  common,
  busy,
  saving,
  onClick,
}: {
  common: boolean;
  busy: boolean;
  saving: boolean;
  onClick: () => void;
}) {
  const t = useMessages(messages);
  const label = saving ? t.saving : common ? t.unpin : t.pin;
  return (
    <button
      type="button"
      className="prompt-action prompt-pin"
      aria-pressed={common}
      aria-busy={saving || undefined}
      aria-label={label}
      title={label}
      disabled={busy}
      onClick={onClick}
    >
      {saving ? (
        <Icon size={14} stroke={2}>
          <circle cx="12" cy="12" r="8" opacity={0.2} />
          <path d="M12 4a8 8 0 0 1 8 8" strokeLinecap="round" />
        </Icon>
      ) : (
        <Icon size={14} stroke={1.7}>
          <path d="M9 4h6l-1 6 3.5 3.5h-11L10 10z" strokeLinejoin="round" />
          <path d="M12 13.5V20" fill="none" strokeLinecap="round" />
        </Icon>
      )}
    </button>
  );
}
