import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import {
  capabilityProblem,
  chatDirectoryError,
  useApi,
  type ChatHandoff,
  type ChatSnapshot,
  capabilityDetail,
  type ChatCapability,
} from "../../../api";
import { useLocale, useMessages } from "../../../lib/i18n";
import { chatCapabilitiesQuery, handoffContextQuery } from "../../../queries/chat";
import { Button } from "../../../shared/Button";
import { Icon } from "../../../shared/Icon";
import { Spinner } from "../../../shared/Spinner";
import { SkeletonBlock } from "../../../shared/states";
import { useAgentName } from "../../../widgets/agents";
import { messages } from "./messages";
import "./Handoff.css";
import { ProblemText } from "../../../widgets/ProblemText";
import { ActionFailure } from "./ActionFailure";

export function Handoff({
  agent,
  sessionId,
  recovering,
  initialDirectory,
  close,
  onStarted,
}: {
  agent: string;
  sessionId: string;
  recovering: boolean;
  initialDirectory: string | null;
  close: () => void;
  /** The connection the hand-off started, which the pane shows next. */
  onStarted: (view: ChatSnapshot) => void;
}) {
  const api = useApi();
  const t = useMessages(messages);
  const locale = useLocale();
  const [chosenTarget, setTarget] = useState<string | null>(recovering ? agent : null);
  const [workingDirectory, setWorkingDirectory] = useState<string | null>(initialDirectory);
  const [edited, setEdited] = useState<string | null>(null);
  const [instruction, setInstruction] = useState("");
  const instructionHint = useId();
  const [preview, setPreview] = useState<ChatHandoff | null>(null);
  const [step, setStep] = useState<"pick" | "prepare" | "start" | null>(null);
  const busy = step !== null;
  const [failure, setFailure] = useState<{ error: unknown } | null>(null);
  // A working directory that is gone has a next step of its own; anything else keeps its rejection.
  const fail = (e: unknown) => setFailure({ error: chatDirectoryError(e) ? t.missingDirectory : e });
  const pending = useRef<string | null>(null);
  const mounted = useRef(true);
  const context = useQuery(handoffContextQuery(api, agent, sessionId, locale));
  const capabilities = useQuery(chatCapabilitiesQuery(api));
  // Switching suggests the first other agent this build can chat with; recovering keeps the
  // conversation's own agent.
  const suggested = capabilities.data?.find((item) => item.agent !== agent)?.agent;
  const target = chosenTarget ?? suggested ?? agent;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (pending.current) void api.chatDiscardHandoff(pending.current);
    };
  }, [api]);
  const pickDirectory = async () => {
    setStep("pick");
    setFailure(null);
    try {
      const chosen = await api.pickDirectory(t.chooseWorkingDirectory);
      if (chosen !== null) setWorkingDirectory(chosen);
    } catch (e) {
      fail(e);
    } finally {
      setStep(null);
    }
  };
  const prepare = async () => {
    setStep("prepare");
    setFailure(null);
    try {
      const result = await api.chatPrepareHandoff(
        agent,
        sessionId,
        target,
        { context: edited ?? context.data?.markdown ?? "", instruction },
        workingDirectory,
      );
      if (!mounted.current) {
        await api.chatDiscardHandoff(result.id);
        return;
      }
      pending.current = result.id;
      setPreview(result);
    } catch (e) {
      fail(e);
    } finally {
      setStep(null);
    }
  };
  const start = async () => {
    if (!preview || busy) return;
    setStep("start");
    setFailure(null);
    try {
      const view = await api.chatStartHandoff(preview.id);
      pending.current = null;
      if (!mounted.current) return;
      onStarted(view);
    } catch (e) {
      fail(e);
      setPreview(null);
      pending.current = null;
    } finally {
      setStep(null);
    }
  };
  const available = capabilities.data?.find((item) => item.agent === target);
  const readError = context.error ?? capabilities.error;
  return (
    <section className="chat-handoff" aria-label={t.preview}>
      <h2>{preview ? t.finalPreview : t.preview}</h2>
      <div className="chat-handoff-content">
        {preview ? (
          <>
            <p className="chat-working-directory">{preview.cwd}</p>
            <p>{t.masked(preview.masked)}</p>
            <pre className="chat-unsent" tabIndex={0}>
              {preview.markdown}
            </pre>
          </>
        ) : (
          <>
            <TargetPicker capabilities={capabilities} target={target} disabled={busy} onChange={setTarget} />
            {recovering && (
              <div className="chat-field">
                <p className="chat-working-directory">{workingDirectory ?? t.originalWorkingDirectory}</p>
                <div className="chat-actions">
                  <Button pending={step === "pick"} disabled={busy} onClick={() => void pickDirectory()}>
                    {t.chooseWorkingDirectory}
                  </Button>
                </div>
              </div>
            )}
            <ContextField
              reading={context.isPending}
              value={edited ?? context.data?.markdown ?? ""}
              disabled={busy}
              onChange={setEdited}
            />
            <label className="chat-field">
              {t.instruction}
              <textarea
                className="chat-instruction"
                aria-describedby={instructionHint}
                disabled={busy}
                value={instruction}
                onChange={(e) => setInstruction(e.target.value)}
              />
            </label>
            <p id={instructionHint}>{t.instructionHint}</p>
            {!capabilities.isPending && !available?.available && <TargetProblem capability={available} />}
          </>
        )}
        <ActionFailure failure={failure ?? (readError === null ? null : { error: readError })} />
      </div>
      <HandoffFooter
        preview={preview}
        step={step}
        canPrepare={!context.isPending && !!available?.available}
        onClose={close}
        onBack={(id) => {
          void api.chatDiscardHandoff(id);
          pending.current = null;
          setPreview(null);
        }}
        onStart={() => void start()}
        onPrepare={() => void prepare()}
      />
    </section>
  );
}

/** Why the chosen agent cannot take the conversation, and the system's own words when it has any. */
function TargetProblem({ capability }: { capability: ChatCapability | undefined }) {
  const t = useMessages(messages);
  const locale = useLocale();
  return (
    <ProblemText detail={capabilityDetail(capability)}>
      {capabilityProblem(capability, locale) ?? t.noTarget}
    </ProblemText>
  );
}

/** The agent to hand off to; while the agents are read, a spinner turns inside the empty picker. */
function TargetPicker({
  capabilities,
  target,
  disabled,
  onChange,
}: {
  capabilities: UseQueryResult<ChatCapability[]>;
  target: string;
  disabled: boolean;
  onChange: (agent: string) => void;
}) {
  const t = useMessages(messages);
  const agentName = useAgentName();
  return (
    <label className="chat-field">
      {t.target}
      <span className="chat-select">
        <select
          value={target}
          disabled={disabled || capabilities.isPending}
          onChange={(e) => onChange(e.target.value)}
        >
          {capabilities.data?.map((item) => (
            <option key={item.agent} value={item.agent}>
              {agentName(item.agent)}
            </option>
          ))}
        </select>
        <Icon size={13}>
          <path d="m6 9 6 6 6-6" />
        </Icon>
        {capabilities.isPending && (
          <span className="chat-select-spinner">
            <Spinner label={t.readingAgents} />
          </span>
        )}
      </span>
    </label>
  );
}

/** The context to send; while it is read the field keeps its frame, with lines and a spinner. */
function ContextField({
  reading,
  value,
  disabled,
  onChange,
}: {
  reading: boolean;
  value: string;
  disabled: boolean;
  onChange: (text: string) => void;
}) {
  const t = useMessages(messages);
  if (reading) {
    return (
      <div className="chat-context chat-context-loading">
        <SkeletonBlock shape="line" className="chat-context-line" />
        <SkeletonBlock shape="line" className="chat-context-line" />
        <SkeletonBlock shape="line" />
        <span className="chat-context-spinner">
          <Spinner label={t.readingContext} />
        </span>
      </div>
    );
  }
  return (
    <textarea
      className="chat-context"
      aria-label={t.edited}
      disabled={disabled}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}

/** The hand-off's actions: before the preview, redact and preview; then go back or send and start. */
function HandoffFooter({
  preview,
  step,
  canPrepare,
  onClose,
  onBack,
  onStart,
  onPrepare,
}: {
  preview: ChatHandoff | null;
  step: "pick" | "prepare" | "start" | null;
  canPrepare: boolean;
  onClose: () => void;
  onBack: (id: string) => void;
  onStart: () => void;
  onPrepare: () => void;
}) {
  const t = useMessages(messages);
  const busy = step !== null;
  return (
    <footer className="chat-handoff-footer">
      {preview && <p>{t.willRun}</p>}
      <div className="chat-actions">
        <Button variant="ghost" disabled={busy} onClick={onClose}>
          {t.cancel}
        </Button>
        {preview ? (
          <>
            <Button variant="ghost" disabled={busy} onClick={() => onBack(preview.id)}>
              <Icon size={14}>
                <path d="m14 6-6 6 6 6" />
              </Icon>
              {t.back}
            </Button>
            <Button variant="primary" pending={step === "start"} onClick={onStart}>
              {t.startHandoff}
            </Button>
          </>
        ) : (
          <Button
            variant="primary"
            pending={step === "prepare"}
            disabled={busy || !canPrepare}
            onClick={onPrepare}
          >
            {t.redact}
          </Button>
        )}
      </div>
    </footer>
  );
}
