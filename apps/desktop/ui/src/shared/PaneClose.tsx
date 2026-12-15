import { Icon } from "./Icon";
import "./PaneClose.css";

export function PaneClose({ label, onClose }: { label: string; onClose: () => void }) {
  return (
    <button type="button" className="pane-close" aria-label={label} title={label} onClick={onClose}>
      <Icon size={12} stroke={2.2}>
        <path d="M6 6l12 12M18 6L6 18" />
      </Icon>
    </button>
  );
}
