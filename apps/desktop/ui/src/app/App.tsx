import { FirstMarkdown } from "../widgets/MarkdownLibrary";
import { useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { useApi, errorDetail, failureSentence } from "../api";
import { Onboarding } from "../features/onboarding/Onboarding";
import { useFollowupDispatch } from "../features/projects/conversation/followups";
import { MyData } from "../features/settings/MyData";
import { CommandLineSettings } from "../features/settings/CommandLineSettings";
import { GeneralSettings } from "../features/settings/GeneralSettings";
import { UpdateConfirm } from "../features/settings/UpdateConfirm";
import { useAppUpdates } from "../features/settings/useAppUpdates";
import { SyncStallNotice, SyncUnreadNotice, WatchStatus } from "../features/sync/SyncStatus";
import { useLocale, useMessages } from "../lib/i18n";
import { appKeys, firstRunQuery, syncStallQuery, syncStateQuery, watchProblemQuery } from "../queries/app";
import { refreshAfter } from "../queries/changes";
import { BrandMark, brandName } from "../shared/brand";
import { Button } from "../shared/Button";
import { useShortcut } from "../shared/keyboard";
import { RenderBoundary } from "../shared/RenderBoundary";
import { useFolderAnswers } from "../widgets/FolderAccess";
import { useSyncFailure } from "../widgets/SyncFailure";
import { ProblemText } from "../widgets/ProblemText";
import { messages } from "./messages";
import { PageContent } from "./pages";
import { usePageNavigation } from "./usePageNavigation";
import { QuitConfirm } from "./QuitConfirm";
import { useRecoveryText } from "./recovery-text";
import { Rail, SettingsRail, TitleBarSpace } from "./Rail";
import { NavigationContext } from "../shared/navigation";
import type { SettingsSection } from "../shared/places";
import { useUiHealth } from "./ui-health";
import { useCountedOpen, useUiLanguageReport } from "./usage";
import { LibraryHost } from "../widgets/LibraryReader";
import "./App.css";

/** Reloads what each change the shell reports can have made stale. */
function useReloadOnDataChange() {
  const api = useApi();
  const queryClient = useQueryClient();
  useEffect(() => {
    let unsubscribe: (() => void) | undefined;
    let cancelled = false;
    void api
      .onDataChanged((changes, receipts) => void refreshAfter(queryClient, changes, receipts))
      .then((stop) => {
        if (cancelled) stop();
        else unsubscribe = stop;
      });
    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, [api, queryClient]);
}

/**
 * Whether the first-run screen shows, and entering Catch from it. Entering does not wait for the
 * write: the first read can keep the writer busy for minutes, and the stored flag only decides
 * whether the screen shows again at the next start.
 */
function useFirstRun() {
  const api = useApi();
  const queryClient = useQueryClient();
  const options = firstRunQuery(api);
  const done = useQuery(options);
  const [initial, setInitial] = useState<boolean | null>(null);
  const [continued, setContinued] = useState(false);
  // An automatic settings reread must not unmount a pending or failed privacy choice.
  const [heldError, setHeldError] = useState<unknown>(null);
  const decision = heldError === null ? (initial ?? done.data ?? null) : null;
  // An error can clear once the writer creates the settings. Only a successful read or an explicit
  // choice to enter can settle the first screen for this window.
  if (initial === null && done.data !== undefined) setInitial(done.data);
  const enter = useMutation({
    mutationFn: () => api.finishFirstRun(),
    onSuccess: () => queryClient.setQueryData(options.queryKey, true),
  });
  return {
    startup: decision === null && !continued,
    startupError: heldError ?? (done.isError ? done.error : null),
    editingMarkdown: (editing: boolean) =>
      setHeldError((held: unknown) => (editing ? (held ?? done.error) : null)),
    retrying: done.isFetching,
    retryStartup: () => {
      setHeldError(null);
      void done.refetch();
    },
    continueStartup: () => {
      setContinued(true);
      enter.mutate();
    },
    showing: decision === false && !continued && enter.isIdle,
    enter,
  };
}

/** The window: whichever view the app is in, with the question before quitting above it. */
export function App() {
  useReloadOnDataChange();
  useUiLanguageReport();
  useRecoveryText();
  useFolderAnswers();
  return (
    <>
      <LibraryHost>
        <AppView />
      </LibraryHost>
      <QuitConfirm />
    </>
  );
}

/** Reading the local settings at startup failed: why, then a retry or starting without them. */
function StartupFailure({
  error,
  retrying,
  onRetry,
  onEditing,
  onContinue,
}: {
  error: unknown;
  retrying: boolean;
  onEditing: (editing: boolean) => void;
  onRetry: () => void;
  onContinue: () => void;
}) {
  const t = useMessages(messages);
  const locale = useLocale();
  const saving = useIsMutating({ mutationKey: appKeys.markdownGeneration }) > 0;
  return (
    <>
      <ProblemText className="app-starting-error" role="alert" detail={errorDetail(error)}>
        {failureSentence(t.cannotReadStartup, error, locale)}
      </ProblemText>
      <div className="app-starting-data">
        <FirstMarkdown onEditing={onEditing} />
      </div>
      <div className="app-starting-actions">
        <Button onClick={onRetry} disabled={saving} pending={retrying}>
          {t.retry}
        </Button>
        <Button variant="tonal" disabled={saving} onClick={onContinue}>
          {t.continueStartup}
        </Button>
      </div>
    </>
  );
}

function AppView() {
  useFollowupDispatch();
  const api = useApi();
  const t = useMessages(messages);
  const locale = useLocale();
  const previewTitle = t.samplePreviewTitle;
  useEffect(() => {
    if (api.samplePreview) document.title = `${brandName} · ${previewTitle}`;
  }, [api.samplePreview, previewTitle]);
  const firstRun = useFirstRun();
  const { data: sync } = useQuery(syncStateQuery(api));
  const { data: watchProblem = null } = useQuery(watchProblemQuery(api));
  const { data: stall = null } = useQuery(syncStallQuery(api));
  const syncFailure = useSyncFailure(sync);
  const navigation = usePageNavigation();
  const { current, place, settingsSection, navigate } = navigation;
  const open = useCountedOpen(place, current, navigation.open);
  useUiHealth(!firstRun.startup, sync?.state === "synced", current);
  const updates = useAppUpdates(!firstRun.showing && current === "settings" && settingsSection === "general");
  const [previewDismissed, setPreviewDismissed] = useState(false);
  // ⌘K on macOS and Ctrl+K elsewhere open search from any page, text fields included, as the
  // design's rail shows.
  useShortcut({ key: "k", command: true }, (event) => {
    event.preventDefault();
    if (!firstRun.startup && !firstRun.showing) navigate("search");
  });
  const previewNotice = api.samplePreview && !previewDismissed && (
    <div className="app-preview-notice">
      <p>{t.samplePreview}</p>
      <Button small onClick={() => setPreviewDismissed(true)}>
        {t.dismissSamplePreview}
      </Button>
    </div>
  );
  // Settings · Sources and projects shows the unreadable records themselves, so the notice would repeat them.
  const showSyncProblem =
    sync?.state === "synced_with_errors" &&
    !firstRun.showing &&
    !(current === "settings" && settingsSection === "sources");
  const problems = (showSyncProblem || stall !== null || watchProblem !== null || firstRun.enter.isError) && (
    <div className="app-problem">
      {stall !== null && <SyncStallNotice stall={stall} />}
      {showSyncProblem && <SyncUnreadNotice state={sync} />}
      {watchProblem !== null && <WatchStatus problem={watchProblem} />}
      {firstRun.enter.isError && (
        <ProblemText
          className="app-problem-line"
          role="alert"
          detail={errorDetail(firstRun.enter.error)}
          action={<Button onClick={() => firstRun.enter.mutate()}>{t.retry}</Button>}
        >
          {failureSentence(t.cannotRememberEntry, firstRun.enter.error, locale)}
        </ProblemText>
      )}
    </div>
  );
  if (firstRun.startup) {
    return (
      <div className="app-first-run">
        {!api.samplePreview && <TitleBarSpace />}
        {previewNotice}
        <main className="app-starting">
          <BrandMark size={44} />
          <h1>{t.openingCatch}</h1>
          {firstRun.startupError === null ? (
            <>
              <p role="status">{t.readingLocalSettings}</p>
              <span className="app-starting-progress" aria-hidden="true" />
            </>
          ) : (
            <StartupFailure
              error={firstRun.startupError}
              retrying={firstRun.retrying}
              onEditing={firstRun.editingMarkdown}
              onRetry={firstRun.retryStartup}
              onContinue={firstRun.continueStartup}
            />
          )}
        </main>
      </div>
    );
  }
  if (firstRun.showing) {
    return (
      <div className="app-first-run" data-catch-view="onboarding">
        {!api.samplePreview && <TitleBarSpace />}
        {previewNotice}
        {problems}
        <RenderBoundary resetKey="onboarding" scope="startup">
          <Onboarding
            syncFailure={syncFailure}
            onEnter={(target) => {
              if (target) open(target);
              firstRun.enter.mutate();
            }}
          />
        </RenderBoundary>
      </div>
    );
  }
  return (
    <NavigationContext value={open}>
      <div className="app">
        <UpdateConfirm {...updates} />
        {previewNotice}
        <div className="app-body">
          {current === "settings" ? (
            <SettingsRail
              section={settingsSection}
              unreadUpdate={updates.unread}
              onSelect={navigation.setSettingsSection}
              onBack={navigation.backFromSettings}
            />
          ) : (
            <Rail
              current={current}
              place={place}
              unreadUpdate={updates.unread}
              pendingUpdate={updates.pending}
              onUpdate={updates.installAndRestart}
              onNavigate={navigate}
              onOpen={open}
            />
          )}
          <main className="app-main" data-catch-view="main">
            {problems}
            <RenderBoundary resetKey={JSON.stringify([current, place])}>
              <PageContent
                current={current}
                syncFailure={syncFailure}
                place={place}
                open={open}
                returnPage={navigation.returnPage}
                backToSource={navigation.backToSource}
                settingsReturnPage={navigation.settingsReturnPage}
              >
                {current === "settings"
                  ? sectionPage(settingsSection, updates, navigation.setSettingsSection)
                  : null}
              </PageContent>
            </RenderBoundary>
          </main>
        </div>
      </div>
    </NavigationContext>
  );
}

/** A settings section drawn apart from 来源与项目, which is the settings page itself; null for that one. */
function sectionPage(
  section: SettingsSection,
  updates: ReturnType<typeof useAppUpdates>,
  select: (s: SettingsSection) => void,
) {
  if (section === "data") return <MyData select={select} />;
  if (section === "general") return <GeneralSettings updates={updates} />;
  if (section === "commandLine") return <CommandLineSettings />;
  return null;
}
