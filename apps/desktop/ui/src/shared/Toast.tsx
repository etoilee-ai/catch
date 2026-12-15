import { useCallback, useEffect, useRef, useState } from "react";

import { Icon } from "./Icon";
import { Spinner } from "./Spinner";
import "./Toast.css";

/** How long a note stays: long enough to read a short sentence. */
const SHOWN_MS = 2200;

/**
 * The design's short note at the foot of the window after an action that leaves nothing else to see,
 * such as 已复制原文. `flash` shows a note and replaces one still showing.
 */
export function useToast<Message = string>(): { toast: Message | null; flash: (message: Message) => void } {
  const [toast, setToast] = useState<Message | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const flash = useCallback((message: Message) => {
    clearTimeout(timer.current);
    setToast(() => message);
    timer.current = setTimeout(() => setToast(null), SHOWN_MS);
  }, []);
  return { toast, flash };
}

/** `pending` says the action is still running, with a spinner where the done mark goes. */
export function Toast({
  message,
  announceOnly = false,
  pending = false,
}: {
  message: string | null;
  announceOnly?: boolean;
  pending?: boolean;
}) {
  return (
    <div className={announceOnly ? "visually-hidden" : "toast-anchor"} role="status">
      {message !== null && (announceOnly ? message : <ToastMessage message={message} pending={pending} />)}
    </div>
  );
}

export function ToastMessage({ message, pending = false }: { message: string; pending?: boolean }) {
  return (
    <span className="toast">
      {pending ? (
        <Spinner />
      ) : (
        <Icon size={13} stroke={2.2}>
          <path d="M5 12l5 5 9-10" />
        </Icon>
      )}
      {message}
    </span>
  );
}
