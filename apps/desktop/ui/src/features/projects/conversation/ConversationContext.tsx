import { useEffect, useRef, type ReactNode } from "react";
import {
  historyNoticeDetail,
  historyNoticeText,
  type ChatHistory,
  type ChatRelay,
  type ChatSnapshot,
} from "../../../api";
import { useLocale, useMessages } from "../../../lib/i18n";
import { useAgentName } from "../../../widgets/agents";
import { Button } from "../../../shared/Button";
import { Spinner } from "../../../shared/Spinner";
import { Icon } from "../../../shared/Icon";
import { Tooltip } from "../../../shared/Tooltip";
import { ProblemText } from "../../../widgets/ProblemText";
import { useShortPath } from "../../../widgets/paths";
import { messages } from "./messages";
import "./ConversationContext.css";

export function HistoryNotice({ notice }: { notice: ChatHistory["notice"] | false | undefined }) {
  const locale = useLocale();
  if (!notice) return null;
  return (
    <ProblemText role="status" detail={historyNoticeDetail(notice)}>
      {historyNoticeText(notice, locale)}
    </ProblemText>
  );
}

export type ConversationBranch = NonNullable<ChatHistory["branches"]>[number];

function ChildConversationNavigation({ branch, back }: { branch: ConversationBranch; back: () => void }) {
  const t = useMessages(messages);
  const name = t.subConversation(branch.label || branch.id);
  return (
    <nav className="conversation-child-navigation" aria-label={t.conversationHierarchy}>
      <Button
        small
        variant="ghost"
        data-child-back
        aria-label={t.backToParent}
        onClick={back}
        icon={
          <Icon size={12}>
            <path d="m15 6-6 6 6 6" />
          </Icon>
        }
      >
        {t.parentConversation}
      </Button>
      <Icon size={11}>
        <path d="m15 4-6 16" />
      </Icon>
      <Tooltip className="conversation-child-name" content={name}>
        {() => (
          <span tabIndex={0} aria-current="location">
            {name}
          </span>
        )}
      </Tooltip>
    </nav>
  );
}

export function conversationSourceStatus(
  phase: ChatSnapshot["phase"] | undefined,
  requestKind: string | undefined,
  sourceAvailable: boolean | undefined,
  t: (typeof messages)["zh"],
) {
  if (!phase)
    return sourceAvailable === undefined ? undefined : sourceAvailable ? t.sourceReadable : t.archivedSource;
  return {
    connecting: t.connecting,
    running: requestKind ? t[requestKind === "permission" ? "waitingApproval" : "waitingAnswer"] : t.running,
    cancelling: t.cancelling,
    ready: t.ready,
    occupied: t.occupiedStatus,
    failed: t.connectionFailed,
    closed: t.stopped,
  }[phase];
}

function ConversationBranches({
  branches,
  selectBranch,
}: {
  branches: ConversationBranch[];
  selectBranch: (branch: ConversationBranch) => void;
}) {
  const t = useMessages(messages);
  const children = branches.map((child) => (
    <Button
      small
      variant="ghost"
      key={child.id}
      title={child.label || child.id}
      onClick={() => selectBranch(child)}
    >
      <span>{t.subConversation(child.label || child.id)}</span>
    </Button>
  ));
  return (
    <details
      className="conversation-branches"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !event.currentTarget.open) return;
        event.stopPropagation();
        event.currentTarget.open = false;
        event.currentTarget.querySelector("summary")?.focus();
      }}
    >
      <summary data-child-trigger>
        {t.subConversations(children.length)}
        <Icon size={11}>
          <path d="m6 9 6 6 6-6" />
        </Icon>
      </summary>
      <div className="board-scroll">{children}</div>
    </details>
  );
}

export function ConversationContext({
  details,
  questionCount,
  agent,
  cwd,
  gitBranch,
  sourceStatus,
  agentWorking,
  live,
  archived,
  relay,
  openRelay,
  branches,
  branch,
  selectBranch,
  findOpen,
  showFind,
}: {
  details?: ReactNode;
  questionCount: number | undefined;
  agent: string;
  cwd?: string | null;
  gitBranch?: string;
  sourceStatus?: string;
  agentWorking: boolean;
  live: boolean;
  archived?: boolean;
  relay?: ChatRelay;
  openRelay?: (relay: ChatRelay) => void;
  branches?: ConversationBranch[];
  branch?: ConversationBranch;
  selectBranch: (branch?: ConversationBranch) => void;
  findOpen: boolean;
  showFind: () => void;
}) {
  const t = useMessages(messages);
  const agentName = useAgentName();
  const shortPath = useShortPath();
  const navigation = useRef<HTMLDivElement>(null);
  const restoreParentFocus = useRef(false);
  useEffect(() => {
    if (branch)
      navigation.current?.querySelector<HTMLElement>("[data-child-back]")?.focus({ preventScroll: true });
  }, [branch]);
  useEffect(() => {
    if (!restoreParentFocus.current || branch || !sourceStatus) return;
    const root = navigation.current;
    const trigger =
      root?.querySelector<HTMLElement>("[data-child-trigger]") ??
      root?.querySelector<HTMLElement>("[data-find-trigger]");
    trigger?.focus({ preventScroll: true });
    restoreParentFocus.current = false;
  }, [branch, sourceStatus]);
  return (
    <div className="conversation-navigation" ref={navigation}>
      <div className="conversation-source-facts">
        <span className="conversation-agent">{agentName(agent)}</span>
        {sourceStatus && (
          <span
            className={agentWorking ? "conversation-working" : undefined}
            role={live ? "status" : undefined}
          >
            {agentWorking && <Spinner />}
            {sourceStatus}
          </span>
        )}
        {!branch && archived && <span>{t.archivedConversation}</span>}
        {questionCount !== undefined && <span className="question-count">{t.questions(questionCount)}</span>}
        {cwd && (
          <span className="conversation-cwd" title={cwd}>
            {shortPath(cwd)}
          </span>
        )}
        {gitBranch && (
          <span className="conversation-branch-name" title={t.gitBranch(gitBranch)}>
            {gitBranch}
          </span>
        )}
      </div>
      <div className="conversation-navigation-actions">
        {branch ? (
          <ChildConversationNavigation
            branch={branch}
            back={() => {
              restoreParentFocus.current = true;
              selectBranch();
            }}
          />
        ) : (
          <>
            {relay && openRelay && (
              <Button small variant="ghost" onClick={() => openRelay(relay)}>
                {t.relay(agentName(relay.source_agent))}
              </Button>
            )}
            {!!branches?.length && <ConversationBranches branches={branches} selectBranch={selectBranch} />}
          </>
        )}
        {details}
        <Button
          small
          variant="ghost"
          data-icon-only=""
          data-find-trigger
          aria-label={t.find}
          title={t.find}
          aria-expanded={findOpen}
          onClick={showFind}
        >
          <Icon size={13}>
            <circle cx="11" cy="11" r="7" />
            <path d="m20 20-3.5-3.5" />
          </Icon>
        </Button>
      </div>
    </div>
  );
}
