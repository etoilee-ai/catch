import { useEffect, useState } from "react";

export const CONTEXT_COPY_DONE_MS = 3000;
export const CONTEXT_COPY_NOTE_MS = 6000;

type Feedback = { kind: "copied"; masked: number } | { kind: "failed"; error: unknown };

/** Each completion owns fresh deadlines; failure feedback waits for retry or dismissal. */
export function useContextCopyFeedback() {
  const [result, setResult] = useState<Feedback | null>(null);
  const [copied, setCopied] = useState(false);
  const [paused, setPaused] = useState(false);
  useEffect(() => {
    if (result?.kind !== "copied") return;
    const timer = setTimeout(() => setCopied(false), CONTEXT_COPY_DONE_MS);
    return () => clearTimeout(timer);
  }, [result]);
  useEffect(() => {
    if (result?.kind !== "copied" || paused) return;
    const timer = setTimeout(() => setResult(null), CONTEXT_COPY_NOTE_MS);
    return () => clearTimeout(timer);
  }, [result, paused]);
  return {
    result,
    copied,
    pause: setPaused,
    begin: () => {
      setResult((current) => (current?.kind === "failed" ? current : null));
      setCopied(false);
      setPaused(false);
    },
    clear: () => {
      setResult(null);
      setCopied(false);
      setPaused(false);
    },
    succeed: (masked: number) => {
      setResult({ kind: "copied", masked });
      setCopied(true);
      setPaused(false);
    },
    fail: (error: unknown) => {
      setResult({ kind: "failed", error });
      setCopied(false);
      setPaused(false);
    },
  };
}
