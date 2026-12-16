import { CONFIRMATION_RISKS, DEFAULT_CONFIRMATION_SECONDS, type ConfirmationMode, type ConfirmationOverride } from "@freefall/protocol";
import { useEffect, useState, type FormEvent } from "react";
import { BundleListEditor } from "../components/BundleListEditor.tsx";
import { Async, ErrorNotice, PageTitle, SuccessNotice } from "../components/common.tsx";
import { useAsync } from "../hooks.ts";
import { useI18n } from "../i18n.tsx";
import { toDraft, validateDraft, type PolicyDraft } from "../lib/policy.ts";
import { useAdmin } from "../session.tsx";

/** App allowlist/blocklist, confirmation policy (overrides only stricter) and retention. */
export function PolicyPage() {
  const { t } = useI18n();
  const { api, workspaceId } = useAdmin();
  const state = useAsync(() => api.getPolicy(workspaceId), [api, workspaceId]);
  return (
    <>
      <PageTitle>{t("policy.title")}</PageTitle>
      <Async state={state}>{(policy) => <PolicyForm initial={toDraft(policy)} />}</Async>
    </>
  );
}

function PolicyForm({ initial }: { initial: PolicyDraft }) {
  const { t } = useI18n();
  const { api, workspaceId } = useAdmin();
  const [draft, setDraft] = useState<PolicyDraft>(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>(undefined);
  const [saved, setSaved] = useState(false);
  const [showIssues, setShowIssues] = useState(false);
  useEffect(() => setDraft(initial), [initial]);

  const issues = validateDraft(draft);
  const patch = (p: Partial<PolicyDraft>) => {
    setSaved(false);
    setDraft((d) => ({ ...d, ...p }));
  };
  const conf = draft.confirmation;
  const setConf = (p: Partial<PolicyDraft["confirmation"]>) => patch({ confirmation: { ...conf, ...p } });
  const setOverride = (i: number, p: Partial<ConfirmationOverride>) => setConf({ overrides: conf.overrides.map((o, idx) => (idx === i ? { ...o, ...p } : o)) });
  const usedRisks = new Set(conf.overrides.map((o) => o.riskCategory));
  const nextRisk = CONFIRMATION_RISKS.find((r) => !usedRisks.has(r));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setShowIssues(true);
    if (issues.length > 0) return;
    setSaving(true);
    setError(undefined);
    try {
      await api.putPolicy(workspaceId, draft);
      setSaved(true);
    } catch (err) {
      setError(err);
    } finally {
      setSaving(false);
    }
  };

  const num = (v: string, fallback: number) => (Number.isFinite(Number(v)) && v !== "" ? Math.trunc(Number(v)) : fallback);

  return (
    <form onSubmit={submit} noValidate>
      <section className="card" aria-labelledby="apps-h">
        <h2 id="apps-h">{t("policy.apps")}</h2>
        <p className="hint">{t("policy.appsHelp")}</p>
        <BundleListEditor title={t("policy.allowlist")} help={t("policy.allowlistHelp")} values={draft.appAllowlist} onChange={(v) => patch({ appAllowlist: v })} />
        <BundleListEditor title={t("policy.blocklist")} help={t("policy.blocklistHelp")} values={draft.appBlocklist} onChange={(v) => patch({ appBlocklist: v })} />
      </section>

      <section className="card" aria-labelledby="conf-h">
        <h2 id="conf-h">{t("confirm.title")}</h2>
        <p className="hint">{t("confirm.help")}</p>
        <div className="form-grid">
          <div className="field">
            <label htmlFor="def-mode">{t("confirm.defaultMode")}</label>
            <select id="def-mode" value={conf.defaultMode} onChange={(e) => setConf({ defaultMode: e.target.value as ConfirmationMode })}>
              <option value="countdown">{t("confirm.mode.countdown")}</option>
              <option value="explicit">{t("confirm.mode.explicit")}</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor="def-sec">{t("confirm.defaultSeconds")}</label>
            <input id="def-sec" type="number" min={DEFAULT_CONFIRMATION_SECONDS} max={30} value={conf.defaultSeconds} onChange={(e) => setConf({ defaultSeconds: num(e.target.value, conf.defaultSeconds) })} />
          </div>
        </div>
        <h3>{t("confirm.overrides")}</h3>
        {conf.overrides.length > 0 && (
          <table>
            <caption className="visually-hidden">{t("confirm.overrides")}</caption>
            <thead>
              <tr>
                <th scope="col">{t("confirm.risk")}</th>
                <th scope="col">{t("confirm.mode")}</th>
                <th scope="col">{t("confirm.seconds")}</th>
                <th scope="col">
                  <span className="visually-hidden">{t("seats.actions")}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {conf.overrides.map((o, i) => (
                <tr key={o.riskCategory}>
                  <td>
                    <label htmlFor={`ov-risk-${i}`} className="visually-hidden">
                      {t("confirm.risk")}
                    </label>
                    <select id={`ov-risk-${i}`} value={o.riskCategory} onChange={(e) => setOverride(i, { riskCategory: e.target.value as ConfirmationOverride["riskCategory"] })}>
                      {CONFIRMATION_RISKS.filter((r) => r === o.riskCategory || !usedRisks.has(r)).map((r) => (
                        <option key={r} value={r}>
                          {t(`risk.${r}`)}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td>
                    <label htmlFor={`ov-mode-${i}`} className="visually-hidden">
                      {t("confirm.mode")} ({t(`risk.${o.riskCategory as (typeof CONFIRMATION_RISKS)[number]}`)})
                    </label>
                    <select id={`ov-mode-${i}`} value={o.mode} onChange={(e) => setOverride(i, { mode: e.target.value as ConfirmationMode })}>
                      <option value="countdown">{t("confirm.mode.countdown")}</option>
                      <option value="explicit">{t("confirm.mode.explicit")}</option>
                    </select>
                  </td>
                  <td>
                    <label htmlFor={`ov-sec-${i}`} className="visually-hidden">
                      {t("confirm.seconds")} ({t(`risk.${o.riskCategory as (typeof CONFIRMATION_RISKS)[number]}`)})
                    </label>
                    <input id={`ov-sec-${i}`} type="number" min={1} max={30} value={o.seconds} onChange={(e) => setOverride(i, { seconds: Math.min(30, Math.max(1, num(e.target.value, o.seconds))) })} />
                  </td>
                  <td>
                    <button type="button" className="btn" aria-label={t("confirm.removeOverride", { risk: t(`risk.${o.riskCategory as (typeof CONFIRMATION_RISKS)[number]}`) })} onClick={() => setConf({ overrides: conf.overrides.filter((_, idx) => idx !== i) })}>
                      {t("common.remove")}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <button
          type="button"
          className="btn"
          disabled={nextRisk === undefined}
          onClick={() =>
            nextRisk !== undefined &&
            setConf({ overrides: [...conf.overrides, { riskCategory: nextRisk, mode: "explicit", seconds: Math.max(conf.defaultSeconds, DEFAULT_CONFIRMATION_SECONDS) }] })
          }
        >
          {t("confirm.addOverride")}
        </button>
      </section>

      <section className="card" aria-labelledby="cap-h">
        <h2 id="cap-h">{t("policy.capabilities")}</h2>
        <label className="check">
          <input type="checkbox" checked={draft.allowScripts} onChange={(e) => patch({ allowScripts: e.target.checked })} />
          {t("policy.allowScripts")}
        </label>
        <label className="check">
          <input type="checkbox" checked={draft.allowFrameStreaming} onChange={(e) => patch({ allowFrameStreaming: e.target.checked })} />
          {t("policy.allowFrames")}
        </label>
      </section>

      <section className="card" aria-labelledby="ret-h">
        <h2 id="ret-h">{t("policy.retention")}</h2>
        <div className="form-grid">
          <div className="field">
            <label htmlFor="ret-hist">{t("policy.historyDays")}</label>
            <input id="ret-hist" type="number" min={0} max={3650} value={draft.retention.historyDays} onChange={(e) => patch({ retention: { ...draft.retention, historyDays: Math.min(3650, Math.max(0, num(e.target.value, draft.retention.historyDays))) } })} />
          </div>
          <div className="field">
            <label htmlFor="ret-audit">{t("policy.auditDays")}</label>
            <input id="ret-audit" type="number" min={0} max={3650} value={draft.retention.auditDays} onChange={(e) => patch({ retention: { ...draft.retention, auditDays: Math.min(3650, Math.max(0, num(e.target.value, draft.retention.auditDays))) } })} />
          </div>
        </div>
      </section>

      {showIssues && issues.length > 0 && (
        <div className="notice notice-error" role="alert">
          <ul>
            {issues.map((i, n) => (
              <li key={n}>{t(i.key, i.params)}</li>
            ))}
          </ul>
        </div>
      )}
      {error !== undefined && <ErrorNotice error={error} />}
      {saved && <SuccessNotice>{t("common.saved")}</SuccessNotice>}
      <button type="submit" className="btn btn-primary" disabled={saving}>
        {saving ? t("common.saving") : t("common.save")}
      </button>
    </form>
  );
}
