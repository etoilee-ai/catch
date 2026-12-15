import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useEffectEvent, useRef, useState, type RefObject } from "react";

import {
  isExitUnconfirmed,
  useApi,
  type Api,
  type CliInstallResult,
  type CliInstallView,
  type CliUpdateResult,
} from "../api";
import { cliInstallQuery } from "../queries/chat";
import { usePendingAction } from "../shared/pending";
import { useCliInstallProgress } from "./useCliInstallProgress";
import { useCliExitGuard } from "./useCliExitGuard";

export type CliInstallAttempt = "install" | "update" | "login" | "check" | null;
type Attempt = Exclude<CliInstallAttempt, null>;
type Outcome =
  | { kind: "idle" }
  | { kind: "result"; attempt: Attempt; result: CliInstallResult; refreshError?: unknown }
  | { kind: "error"; attempt: Attempt; error: unknown };

function resultAfterLogin(action: Attempt, answer: CliInstallResult, installed: boolean): CliInstallResult {
  const interrupted =
    answer.failure === "cancelled" || answer.failure === "timed_out" || answer.failure === "failed";
  return action === "login" && interrupted && installed ? { ...answer, authentication: "required" } : answer;
}

function installUpdateResult(result: CliUpdateResult): CliInstallResult {
  const reason = result.failure;
  const failure =
    reason === null ||
    reason === "plan_changed" ||
    reason === "active_chats" ||
    reason === "timed_out" ||
    reason === "verification_failed"
      ? reason
      : reason === "updating" || reason === "starting"
        ? "busy"
        : "failed";
  return { failure, detail: result.detail, authentication: null };
}

function clearCheckError(previous: Outcome): Outcome {
  if (previous.kind === "result") return { ...previous, refreshError: undefined };
  return previous.kind === "error" && previous.attempt === "check" ? { kind: "idle" } : previous;
}

function failedCheck(previous: Outcome, error: unknown): Outcome {
  return previous.kind === "result"
    ? { ...previous, refreshError: error }
    : { kind: "error", attempt: "check", error };
}

function hasUnresolvedOutcome(outcome: Outcome): boolean {
  return (
    outcome.kind === "error" ||
    (outcome.kind === "result" &&
      (Boolean(outcome.result.failure) ||
        outcome.refreshError !== undefined ||
        outcome.result.authentication === "required" ||
        outcome.result.authentication === "unknown"))
  );
}

function blocksRecovery(
  plan: CliInstallView | undefined,
  action: Attempt,
  loginOnly: boolean,
  checkProgress: boolean,
): boolean {
  return Boolean(
    (checkProgress && (plan?.phase || (!loginOnly && plan?.action !== "ready"))) ||
    (plan?.blocked &&
      !(plan.blocked === "active_chats" && (loginOnly || action === "login" || checkProgress))),
  );
}

export function useCliInstall(
  agent: string,
  onReady: () => Promise<void>,
  conversation: boolean | "login" = false,
) {
  const loginOnly = conversation === "login";
  const api = useApi();
  const client = useQueryClient();
  const plan = useQuery(cliInstallQuery(api, agent));
  const [outcome, setOutcome] = useState<Outcome>({ kind: "idle" });
  const result = outcome.kind === "result" ? outcome.result : null;
  const error = outcome.kind === "error" ? outcome.error : undefined;
  const attempt = outcome.kind === "idle" ? null : outcome.attempt;
  const refreshError = outcome.kind === "result" ? outcome.refreshError : undefined;
  const { blockedError, unconfirmed, recordFailure } = useCliExitGuard([error, refreshError, plan.error]);
  const blocked = blockedError !== undefined;
  const mounted = useRef(true);
  const maintaining = useRef(0);
  const recovered = useRef(false);
  const pendingAuthentication = useRef(false);
  const finish = async (answer: CliInstallResult, action: Attempt, authenticationCheck = false) => {
    if (!mounted.current || unconfirmed.current) return;
    pendingAuthentication.current ||= answer.authentication === "required";
    setOutcome({ kind: "result", attempt: action, result: answer });
    try {
      // Authentication is independent of installability. A cached maintenance block needs
      // fresh admission evidence before reconnecting.
      const cached = client.getQueryData(cliInstallQuery(api, agent).queryKey);
      const waitForProgress = loginOnly && cached?.blocked === "updating";
      const latest =
        loginOnly && !waitForProgress ? { data: cached } : await plan.refetch({ throwOnError: true });
      if (loginOnly && !waitForProgress) void plan.refetch();
      if (!mounted.current || unconfirmed.current) return;
      // A failed auth slot blocks installation, but not a fresh, read-only authentication check.
      const occupied = blocksRecovery(latest.data, action, loginOnly, authenticationCheck || waitForProgress);
      const normalized = resultAfterLogin(action, answer, latest.data?.action === "ready" && !occupied);
      pendingAuthentication.current ||= normalized.authentication === "required";
      setOutcome({ kind: "result", attempt: action, result: normalized });
      if (!occupied && !recovered.current && !answer.failure && answer.authentication === "authenticated") {
        recovered.current = true;
        await onReady();
        pendingAuthentication.current = false;
      }
    } catch (failure) {
      recovered.current = false;
      if (mounted.current)
        setOutcome({ kind: "result", attempt: action, result: answer, refreshError: recordFailure(failure) });
    }
  };
  const run = usePendingAction(async () => {
    const signIn = loginOnly || (result?.authentication === "required" && plan.data?.action === "ready");
    if (blocked || unconfirmed.current || (!signIn && plan.data?.blocked)) return;
    maintaining.current++;
    const action = signIn ? "login" : plan.data?.action === "update" ? "update" : "install";
    try {
      // The host excludes login while a plan's read-only version probe holds admission.
      if (signIn && client.isFetching({ queryKey: cliInstallQuery(api, agent).queryKey, exact: true })) {
        const pending = await plan.refetch({ cancelRefetch: false });
        if (isExitUnconfirmed(pending.error)) throw pending.error;
      }
      if (unconfirmed.current) return;
      if (action === "update") {
        const planId = plan.data?.plan_id;
        if (!planId) return;
        const updated = await api.chatUpdateCli(agent, planId);
        if (updated.failure) {
          await finish(installUpdateResult(updated), action);
          return;
        }
      }
      const answer = await api.chatInstallCli(agent, signIn);
      await finish(answer, action);
    } catch (failure) {
      if (mounted.current) setOutcome({ kind: "error", attempt: action, error: recordFailure(failure) });
    } finally {
      maintaining.current--;
    }
  });
  const check = usePendingAction(async () => {
    if (blocked || unconfirmed.current) return;
    maintaining.current++;
    try {
      if (loginOnly || pendingAuthentication.current) {
        const answer = await api.chatCliAuthStatus(agent);
        const fresh = await plan.refetch();
        if (isExitUnconfirmed(fresh.error)) throw fresh.error;
        if (unconfirmed.current) return;
        if (run.pending || fresh.data?.phase || fresh.data?.blocked === "updating") {
          if (mounted.current)
            setOutcome({
              kind: "result",
              attempt: "check",
              result: answer,
              refreshError: fresh.error ?? undefined,
            });
        } else await finish(answer, "check", true);
        return;
      }
      const latest = await plan.refetch({ throwOnError: true });
      if (unconfirmed.current) return;
      setOutcome(clearCheckError);
      if (latest.data?.phase || latest.data?.blocked) return;
      if (latest.data?.action === "ready") await finish(await api.chatInstallCli(agent, false), "check");
    } catch (failure) {
      const recorded = recordFailure(failure);
      if (mounted.current) setOutcome((previous) => failedCheck(previous, recorded));
    } finally {
      maintaining.current--;
    }
  });
  const cancel = usePendingAction(async () => {
    if (blocked || unconfirmed.current) return;
    const operation = plan.data?.operation;
    if (!operation) return;
    try {
      if (!(await api.chatCancelCliInstall(agent, operation))) {
        const query = cliInstallQuery(api, agent);
        client.setQueryData(query.queryKey, (previous) =>
          previous?.operation === operation ? { ...previous, phase: null, operation: null } : previous,
        );
        if (loginOnly && !run.pending) check.start();
        else void plan.refetch();
      }
    } catch (failure) {
      if (mounted.current)
        setOutcome({
          kind: "error",
          attempt: plan.data?.phase === "signing_in" ? "login" : "install",
          error: recordFailure(failure),
        });
    }
  });
  const busy = run.pending || check.pending || Boolean(plan.data?.phase);
  const onFocus = useEffectEvent(() => {
    if (!plan.data) return;
    const outstanding =
      pendingAuthentication.current ||
      (conversation && !recovered.current) ||
      plan.data?.action !== "ready" ||
      hasUnresolvedOutcome(outcome);
    if (!blocked && !busy && outstanding) check.start();
  });
  useCliInstallProgress(agent, maintaining, (latest) => {
    if (!blocked && (loginOnly || latest.action === "ready") && maintaining.current === 0) check.start();
  });
  useEffect(() => listenWhileMounted(api, mounted, onFocus), [api]);
  return { plan, result, error, refreshError, attempt, run, check, cancel, busy, blocked, blockedError };
}

function listenWhileMounted(api: Api, mounted: RefObject<boolean>, onFocus: () => void) {
  mounted.current = true;
  let stop: (() => void) | undefined;
  void api.onWindowFocused(onFocus).then((unsubscribe) => {
    if (mounted.current) stop = unsubscribe;
    else unsubscribe();
  });
  return () => {
    mounted.current = false;
    stop?.();
  };
}
