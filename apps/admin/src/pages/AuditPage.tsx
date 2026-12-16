import { AuditKind, type AuditRecord } from "@freefall/protocol";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { ErrorNotice, Loading, PageTitle, SuccessNotice } from "../components/common.tsx";
import { downloadBlob, useAsync } from "../hooks.ts";
import { useI18n } from "../i18n.tsx";
import { useAdmin } from "../session.tsx";

/** Case-insensitive text match across the visible fields of an audit record. */
export function matchesSearch(r: AuditRecord, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (q === "") return true;
  return [r.summary, r.kind, r.actor, r.userId, r.sessionId, r.bundleId, r.actionType].some((v) => v?.toLowerCase().includes(q));
}

const dayStart = (v: string): number | undefined => (v === "" ? undefined : Date.parse(`${v}T00:00:00Z`));
const dayEnd = (v: string): number | undefined => (v === "" ? undefined : Date.parse(`${v}T23:59:59.999Z`));

/** Audit log search, JSONL/CSV export and self-service history deletion. */
export function AuditPage() {
  const { t } = useI18n();
  const { api, workspaceId } = useAdmin();
  const [kind, setKind] = useState<AuditKind | "">("");
  const [userId, setUserId] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [search, setSearch] = useState("");
  const [applied, setApplied] = useState({ kind: "" as AuditKind | "", userId: "", from: "", to: "" });
  const [records, setRecords] = useState<AuditRecord[]>([]);
  const [cursor, setCursor] = useState<string | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(undefined);
  const [exported, setExported] = useState(false);

  const load = useCallback(
    async (append: boolean, after?: string) => {
      setLoading(true);
      setError(undefined);
      try {
        const page = await api.listAudit(workspaceId, {
          limit: 100,
          ...(applied.kind !== "" ? { kind: applied.kind } : {}),
          ...(applied.userId.trim() !== "" ? { userId: applied.userId.trim() } : {}),
          ...(dayStart(applied.from) !== undefined ? { from: dayStart(applied.from)! } : {}),
          ...(dayEnd(applied.to) !== undefined ? { to: dayEnd(applied.to)! } : {}),
          ...(after !== undefined ? { cursor: after } : {}),
        });
        setRecords((prev) => (append ? [...prev, ...page.records] : page.records));
        setCursor(page.nextCursor);
      } catch (e) {
        setError(e);
      } finally {
        setLoading(false);
      }
    },
    [api, workspaceId, applied],
  );
  useEffect(() => void load(false), [load]);

  const apply = (e: FormEvent) => {
    e.preventDefault();
    setApplied({ kind, userId, from, to });
  };

  const doExport = async (format: "jsonl" | "csv") => {
    setExported(false);
    setError(undefined);
    try {
      const file = await api.exportAudit(workspaceId, { format, ...(dayStart(from) !== undefined ? { from: dayStart(from)! } : {}), ...(dayEnd(to) !== undefined ? { to: dayEnd(to)! } : {}) });
      downloadBlob(file.blob, file.filename);
      setExported(true);
    } catch (e) {
      setError(e);
    }
  };

  const shown = records.filter((r) => matchesSearch(r, search));

  return (
    <>
      <PageTitle>{t("audit.title")}</PageTitle>
      <section className="card" aria-labelledby="audit-h">
        <h2 id="audit-h">{t("audit.records")}</h2>
        <form onSubmit={apply} className="form-grid" role="search">
          <div className="field">
            <label htmlFor="a-kind">{t("audit.kind")}</label>
            <select id="a-kind" value={kind} onChange={(e) => setKind(e.target.value as AuditKind | "")}>
              <option value="">{t("common.all")}</option>
              {AuditKind.options.map((k) => (
                <option key={k} value={k}>
                  {k}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="a-user">{t("audit.user")}</label>
            <input id="a-user" type="text" value={userId} onChange={(e) => setUserId(e.target.value)} autoComplete="off" />
          </div>
          <div className="field">
            <label htmlFor="a-from">{t("audit.from")}</label>
            <input id="a-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="a-to">{t("audit.to")}</label>
            <input id="a-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          </div>
          <div className="field field-end">
            <button type="submit" className="btn">
              {t("audit.apply")}
            </button>
          </div>
        </form>
        <div className="row">
          <div className="field grow">
            <label htmlFor="a-search">{t("audit.search")}</label>
            <input id="a-search" type="search" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
          <button type="button" className="btn field-end" onClick={() => void doExport("jsonl")}>
            {t("audit.exportJsonl")}
          </button>
          <button type="button" className="btn field-end" onClick={() => void doExport("csv")}>
            {t("audit.exportCsv")}
          </button>
        </div>
        {exported && <SuccessNotice>{t("audit.exported")}</SuccessNotice>}
        {error !== undefined && <ErrorNotice error={error} onRetry={() => void load(false)} />}
        <div className="table-wrap">
          <table>
            <caption className="visually-hidden">{t("audit.records")}</caption>
            <thead>
              <tr>
                <th scope="col">{t("audit.time")}</th>
                <th scope="col">{t("audit.kind")}</th>
                <th scope="col">{t("audit.actor")}</th>
                <th scope="col">{t("audit.summary")}</th>
              </tr>
            </thead>
            <tbody>
              {shown.length === 0 && !loading ? (
                <tr>
                  <td colSpan={4}>{t("common.empty")}</td>
                </tr>
              ) : (
                shown.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <time dateTime={new Date(r.at).toISOString()}>{new Date(r.at).toISOString().replace("T", " ").slice(0, 19)}</time>
                    </td>
                    <td>
                      <code>{r.kind}</code>
                    </td>
                    <td>{r.actor}</td>
                    <td>{r.summary}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
        {loading && <Loading />}
        {cursor !== undefined && !loading && (
          <button type="button" className="btn" onClick={() => void load(true, cursor)}>
            {t("common.more")}
          </button>
        )}
      </section>
      <MyHistory />
    </>
  );
}

function MyHistory() {
  const { t } = useI18n();
  const { api } = useAdmin();
  const state = useAsync(() => api.listMySessions(50), [api]);
  const [error, setError] = useState<unknown>(undefined);
  const [done, setDone] = useState(false);
  const [confirmAll, setConfirmAll] = useState(false);

  const run = async (work: () => Promise<void>) => {
    setError(undefined);
    setDone(false);
    try {
      await work();
      setDone(true);
      state.reload();
    } catch (e) {
      setError(e);
    }
  };
  const sessions = state.data?.sessions ?? [];

  return (
    <section className="card" aria-labelledby="hist-h">
      <h2 id="hist-h">{t("audit.myHistory")}</h2>
      <p className="hint">{t("audit.myHistoryHelp")}</p>
      {state.error !== undefined && <ErrorNotice error={state.error} onRetry={state.reload} />}
      {error !== undefined && <ErrorNotice error={error} />}
      {done && <SuccessNotice>{t("audit.deleted")}</SuccessNotice>}
      {state.loading && state.data === undefined && state.error === undefined && <Loading />}
      {state.data !== undefined && (sessions.length === 0 ? (
        <p>{t("audit.noSessions")}</p>
      ) : (
        <ul className="plain-list">
          {sessions.map((s) => (
            <li key={s.sessionId} className="row">
              <span className="grow">
                {s.title} <span className="hint">({new Date(s.startedAt).toISOString().slice(0, 10)}, {s.actionCount})</span>
              </span>
              <button type="button" className="btn btn-danger-outline" aria-label={t("audit.deleteSession", { title: s.title })} onClick={() => void run(() => api.deleteMySession(s.sessionId))}>
                {t("common.delete")}
              </button>
            </li>
          ))}
        </ul>
      ))}
      {sessions.length > 0 &&
        (confirmAll ? (
          <div className="row" role="alertdialog" aria-label={t("audit.deleteAll")}>
            <span>{t("audit.deleteAllConfirm")}</span>
            <button type="button" className="btn btn-danger" onClick={() => void run(async () => (setConfirmAll(false), await api.deleteMyHistory()))}>
              {t("common.confirm")}
            </button>
            <button type="button" className="btn" onClick={() => setConfirmAll(false)}>
              {t("common.cancel")}
            </button>
          </div>
        ) : (
          <button type="button" className="btn btn-danger-outline" onClick={() => setConfirmAll(true)}>
            {t("audit.deleteAll")}
          </button>
        ))}
    </section>
  );
}
