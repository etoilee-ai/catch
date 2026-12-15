import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type Api, useApi } from "../../api";
import { useMessages } from "../../lib/i18n";
import { refreshAfter } from "../../queries/changes";
import { localDataQuery } from "../../queries/app";
import { Button } from "../../shared/Button";
import { FolderIcon } from "../../shared/Icon";
import type { SettingsSection } from "../../shared/places";
import { SkeletonRows } from "../../shared/states";
import { WindowDragRegion } from "../../shared/WindowDragRegion";
import { useReadView } from "../../widgets/ReadView";
import { useShortPath } from "../../widgets/paths";
import { SettingsProblem } from "./SettingsProblem";
import { myDataMessages } from "./myDataMessages";
import "./SettingsPage.css";
import "./MyData.css";

type Data = Awaited<ReturnType<Api["localData"]>>;
type Folder = Parameters<Api["openDataFolder"]>[0];
type Props = { select: (section: SettingsSection) => void };

function size(bytes: number | null) {
  if (bytes === null) return "—";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let n = bytes,
    i = 0;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i++;
  }
  return Number(n.toFixed(2)) + " " + units[i];
}

function Storage({ data, select }: Props & { data: Data }) {
  const t = useMessages(myDataMessages);
  const short = useShortPath();
  const api = useApi();
  const open = useMutation({ mutationFn: (folder: Folder) => api.openDataFolder(folder) });
  const rows = [
    { id: "archive", name: t.archive, bytes: data.archive_bytes },
    { id: "index", name: t.index, bytes: data.index_bytes },
    { id: "markdown", name: t.markdown, bytes: data.markdown_bytes, note: t.files(data.files) },
    { id: "backups", name: t.backups, bytes: data.backup_bytes, note: t.copies(data.backups) },
  ] as const;
  const total = rows.reduce((sum, row) => sum + (row.bytes ?? 0), 0);
  function locate(folder: Folder, label: string, path?: string) {
    return (
      <Button
        small
        variant="ghost"
        aria-label={label}
        title={path ?? label}
        icon={<FolderIcon />}
        disabled={open.isPending}
        onClick={() => open.mutate(folder)}
      />
    );
  }
  return (
    <>
      <p className="settings-intro">
        {t.summary(data.projects, data.sessions)} {data.unavailable_libraries.length ? t.measured : t.total}{" "}
        <strong>{size(total)}</strong>
      </p>
      <div className="data-meter" aria-hidden="true">
        {rows.map((row) => (
          <span key={row.id} data-item={row.id} style={{ flexGrow: row.bytes ?? 0 }} />
        ))}
      </div>
      <div className="data-heading">
        <h2 className="settings-subtitle">{t.storage}</h2>
        <span title={data.root}>{short(data.root)}</span>
        {locate("profile", t.profile, data.root)}
      </div>
      <ul className="settings-card">
        {rows.map((row) => (
          <li className="settings-row data-row" key={row.id}>
            <i data-item={row.id} aria-hidden="true" />
            <span>{row.name}</span>
            {"note" in row && <span className="data-detail">{row.note}</span>}
            {row.id === "markdown" && (
              <button className="data-link" onClick={() => select("commandLine")}>
                {t.manage}
              </button>
            )}
            {row.id === "backups" && data.damaged && (
              <button className="data-link" aria-label={t.damaged} onClick={() => open.mutate("damaged")}>
                {t.kept}
              </button>
            )}
            <span className="data-amount">{size(row.bytes)}</span>
            {(row.id === "markdown" && !data.library) || (row.id === "backups" && !data.backups) ? (
              <span className="data-gap" />
            ) : (
              locate(
                row.id,
                t.locate(row.name),
                row.id === "markdown" ? (data.library ?? undefined) : undefined,
              )
            )}
          </li>
        ))}
      </ul>
      {data.unavailable_libraries.map((path) => (
        <p className="settings-hint" key={path}>
          {t.offline(short(path))}
        </p>
      ))}
      {open.isError && <SettingsProblem failed={t.openFailed} error={open.error} />}
    </>
  );
}

function Confirmation({
  data,
  all,
  close,
  confirm,
  pending,
}: {
  data: Data;
  all: boolean;
  close: () => void;
  confirm: () => void;
  pending: boolean;
}) {
  const t = useMessages(myDataMessages);
  const short = useShortPath();
  return (
    <div
      className="settings-card data-confirm"
      role="alertdialog"
      aria-labelledby="cleanup-title"
      aria-describedby="cleanup-scope"
      onKeyDown={(e) => {
        if (e.key === "Escape" && !pending) {
          e.stopPropagation();
          close();
        }
      }}
    >
      <strong id="cleanup-title">{all ? t.questionAll(data.sessions) : t.question(data.unchanged)}</strong>
      <div id="cleanup-scope">
        <p>
          {all
            ? t.scopeAll(data.backups, data.unchanged)
            : t.scope(short(data.library ?? data.root), size(data.unchanged_bytes))}{" "}
          {all && data.damaged && t.damagedScope}
        </p>
        {data.previous_libraries.map((path) => (
          <p key={path}>{t.previous(short(path))}</p>
        ))}
        <p>{t.preserve}</p>
        <p data-warn={all}>{all ? t.warning : t.rebuild}</p>
      </div>
      <div className="settings-actions data-actions">
        <Button variant="ghost" autoFocus disabled={pending} onClick={close}>
          {t.cancel}
        </Button>
        <span className="data-delete">
          <Button disabled={!data.confirmation} pending={pending} onClick={confirm}>
            {all ? t.confirmAll : t.confirmOnly}
          </Button>
        </span>
      </div>
    </div>
  );
}

function Cleanup({ data }: { data: Data }) {
  const api = useApi();
  const client = useQueryClient();
  const t = useMessages(myDataMessages);
  const preview = useMutation({
    mutationFn: async (all: boolean) => ({ all, data: await api.localData(all ? "all" : "markdown", null) }),
  });
  const change = useMutation({
    mutationFn: async (plan: typeof preview.data) => {
      if (!plan) {
        await api.resumeCollection();
        return t.resumed;
      }
      if (!plan.data.confirmation) throw new Error(t.failed);
      await api.cleanData(plan.all, plan.data.confirmation);
      return t.done(plan.data.unchanged, plan.data.files - plan.data.unchanged);
    },
    onSettled: async () => {
      preview.reset();
      await refreshAfter(client, {
        sync: true,
        data: true,
        edits: true,
        chats: true,
        watch: false,
        bodies: true,
      });
    },
  });
  const pending = change.isPending || preview.isPending;
  function review(all: boolean) {
    change.reset();
    preview.mutate(all);
  }
  const plan = preview.data;
  return (
    <>
      <h2 className="settings-subtitle">{t.cleanup}</h2>
      {plan ? (
        <Confirmation
          data={plan.data}
          all={plan.all}
          pending={pending}
          close={preview.reset}
          confirm={() => change.mutate(plan)}
        />
      ) : (
        <ul className="settings-card">
          {data.paused && (
            <li className="settings-row">
              <span className="settings-row-main">{t.pause}</span>
              <Button disabled={pending} onClick={() => change.mutate(undefined)}>
                {t.resume}
              </Button>
            </li>
          )}
          {[false, true].map((all) => (
            <li className="settings-row" key={String(all)}>
              <div className="settings-row-main">
                <span className="settings-row-name">{all ? t.all : t.only}</span>
                <span className="settings-description">{all ? t.allHint : t.onlyHint}</span>
              </div>
              <span className="data-clear" data-warn={all}>
                <Button
                  small
                  variant="secondary"
                  disabled={pending || (!all && !data.library)}
                  pending={preview.isPending && preview.variables === all}
                  onClick={() => review(all)}
                >
                  {t.clear}
                </Button>
              </span>
            </li>
          ))}
        </ul>
      )}
      {change.isSuccess && (
        <p className="settings-description" role="status">
          {change.data}
        </p>
      )}
      {(change.isError || preview.isError) && (
        <SettingsProblem
          failed={change.isError && !change.variables ? t.resumeFailed : t.failed}
          error={change.error ?? preview.error}
        >
          {(!change.isError || change.variables) && (
            <Button onClick={() => review(change.variables?.all ?? preview.variables ?? false)}>
              {t.again}
            </Button>
          )}
        </SettingsProblem>
      )}
    </>
  );
}

export function MyData({ select }: Props) {
  const t = useMessages(myDataMessages);
  const api = useApi();
  const storage = useQuery(localDataQuery(api));
  const view = useReadView(storage, {
    title: t.read,
    reading: <SkeletonRows count={4} label={t.reading} />,
  });
  return (
    <div className="settings-page">
      <WindowDragRegion />
      <section className="settings-content" aria-labelledby="my-data-title">
        <h1 className="settings-title" id="my-data-title">
          {t.title}
        </h1>
        {view.ready ? (
          <>
            <Storage data={view.data} select={select} />
            {view.data.unavailable_libraries.length > 0 && (
              <Button
                small
                variant="ghost"
                pending={storage.isFetching}
                onClick={() => void storage.refetch()}
              >
                {t.remeasure}
              </Button>
            )}
            <Cleanup data={view.data} />
          </>
        ) : (
          view.shown
        )}
        <button className="data-link data-source" onClick={() => select("sources")}>
          {t.sources}
        </button>
      </section>
    </div>
  );
}
