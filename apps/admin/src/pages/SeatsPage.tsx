import type { Seat, SeatRole } from "@freefall/protocol";
import { useState, type FormEvent } from "react";
import { Async, ErrorNotice, PageTitle, SuccessNotice } from "../components/common.tsx";
import { useAsync } from "../hooks.ts";
import { useI18n } from "../i18n.tsx";
import { useAdmin } from "../session.tsx";

const ROLES: SeatRole[] = ["owner", "admin", "member"];

/** Invite, change, suspend and remove seats (FR-20). */
export function SeatsPage() {
  const { t } = useI18n();
  const { api, workspaceId, me } = useAdmin();
  const state = useAsync(() => api.listSeats(workspaceId), [api, workspaceId]);
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [role, setRole] = useState<SeatRole>("member");
  const [error, setError] = useState<unknown>(undefined);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const [confirming, setConfirming] = useState<string | undefined>(undefined);
  const isOwner = me.role === "owner";

  const run = async (work: () => Promise<string | undefined>) => {
    setError(undefined);
    setNotice(undefined);
    try {
      setNotice(await work());
      state.reload();
    } catch (e) {
      setError(e);
    }
  };

  const invite = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      await api.inviteSeat(workspaceId, { email: email.trim(), role, ...(name.trim() !== "" ? { displayName: name.trim() } : {}) });
      const sent = t("seats.invited", { email: email.trim() });
      setEmail("");
      setName("");
      setRole("member");
      return sent;
    });
  };

  const row = (s: Seat) => {
    const locked = s.role === "owner" && !isOwner;
    return (
      <tr key={s.id}>
        <th scope="row">
          {s.displayName ?? s.email}
          {s.displayName !== undefined && <div className="hint">{s.email}</div>}
        </th>
        <td>
          <label className="visually-hidden" htmlFor={`role-${s.id}`}>
            {t("seats.role")}: {s.email}
          </label>
          <select id={`role-${s.id}`} value={s.role} disabled={locked} onChange={(e) => void run(async () => (await api.updateSeat(workspaceId, s.id, { role: e.target.value as SeatRole }), undefined))}>
            {ROLES.filter((r) => r !== "owner" || isOwner || s.role === "owner").map((r) => (
              <option key={r} value={r}>
                {t(`seats.role.${r}`)}
              </option>
            ))}
          </select>
        </td>
        <td>
          <span className={`badge badge-${s.status === "active" ? "good" : s.status === "suspended" ? "bad" : "neutral"}`}>{t(`seats.status.${s.status}`)}</span>
        </td>
        <td className="actions">
          {locked ? (
            <span className="hint">{t("seats.ownerOnly")}</span>
          ) : confirming === s.id ? (
            <>
              <span>{t("seats.removeConfirm", { email: s.email })}</span>
              <button type="button" className="btn btn-danger" onClick={() => void run(async () => (setConfirming(undefined), await api.removeSeat(workspaceId, s.id), undefined))}>
                {t("common.confirm")}
              </button>
              <button type="button" className="btn" onClick={() => setConfirming(undefined)}>
                {t("common.cancel")}
              </button>
            </>
          ) : (
            <>
              {s.status === "active" && (
                <button type="button" className="btn" onClick={() => void run(async () => (await api.updateSeat(workspaceId, s.id, { status: "suspended" }), undefined))}>
                  {t("seats.suspend")}
                  {" "}
                  <span className="visually-hidden">{s.email}</span>
                </button>
              )}
              {s.status === "suspended" && (
                <button type="button" className="btn" onClick={() => void run(async () => (await api.updateSeat(workspaceId, s.id, { status: "active" }), undefined))}>
                  {t("seats.reactivate")}
                  {" "}
                  <span className="visually-hidden">{s.email}</span>
                </button>
              )}
              <button type="button" className="btn btn-danger-outline" onClick={() => setConfirming(s.id)}>
                {t("common.remove")}
                {" "}
                  <span className="visually-hidden">{s.email}</span>
              </button>
            </>
          )}
        </td>
      </tr>
    );
  };

  return (
    <>
      <PageTitle>{t("seats.title")}</PageTitle>
      <section className="card" aria-labelledby="invite-h">
        <h2 id="invite-h">{t("seats.invite")}</h2>
        <form onSubmit={invite} className="form-grid">
          <div className="field">
            <label htmlFor="inv-email">{t("seats.email")}</label>
            <input id="inv-email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="off" />
          </div>
          <div className="field">
            <label htmlFor="inv-name">{t("seats.name")}</label>
            <input id="inv-name" type="text" value={name} maxLength={200} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="inv-role">{t("seats.role")}</label>
            <select id="inv-role" value={role} onChange={(e) => setRole(e.target.value as SeatRole)}>
              {ROLES.filter((r) => r !== "owner" || isOwner).map((r) => (
                <option key={r} value={r}>
                  {t(`seats.role.${r}`)}
                </option>
              ))}
            </select>
          </div>
          <div className="field field-end">
            <button type="submit" className="btn btn-primary" disabled={email.trim() === ""}>
              {t("seats.sendInvite")}
            </button>
          </div>
        </form>
      </section>
      {error !== undefined && <ErrorNotice error={error} />}
      {notice !== undefined && <SuccessNotice>{notice}</SuccessNotice>}
      <Async state={state}>
        {(seats) => (
          <div className="table-wrap">
            <table>
              <caption className="visually-hidden">{t("seats.title")}</caption>
              <thead>
                <tr>
                  <th scope="col">{t("seats.email")}</th>
                  <th scope="col">{t("seats.role")}</th>
                  <th scope="col">{t("seats.status")}</th>
                  <th scope="col">{t("seats.actions")}</th>
                </tr>
              </thead>
              <tbody>{seats.map(row)}</tbody>
            </table>
          </div>
        )}
      </Async>
    </>
  );
}
