import { Async, PageTitle } from "../components/common.tsx";
import { QuotaBar } from "../components/QuotaBar.tsx";
import { useAsync } from "../hooks.ts";
import { useI18n } from "../i18n.tsx";
import { usageByDay } from "../lib/usage.ts";
import { useAdmin } from "../session.tsx";

/** Usage table by user (period totals) and by day (from session-end audit records). */
export function UsagePage() {
  const { t } = useI18n();
  const { api, workspaceId } = useAdmin();
  const state = useAsync(async () => {
    const [usage, seats, ended] = await Promise.all([api.usage(workspaceId), api.listSeats(workspaceId), api.listAudit(workspaceId, { kind: "session.ended", limit: 1000 })]);
    return { usage, seats, days: usageByDay(ended.records) };
  }, [api, workspaceId]);

  return (
    <>
      <PageTitle>{t("usage.title")}</PageTitle>
      <Async state={state}>
        {({ usage, seats, days }) => {
          const who = (userId: string | undefined) => {
            const seat = seats.find((s) => s.userId === userId || s.id === userId);
            return seat?.displayName ?? seat?.email ?? userId ?? "";
          };
          return (
            <>
              <section aria-labelledby="by-user">
                <h2 id="by-user">{t("usage.byUser")}</h2>
                <div className="table-wrap">
                  <table>
                    <caption className="visually-hidden">{t("usage.byUser")}</caption>
                    <thead>
                      <tr>
                        <th scope="col">{t("usage.user")}</th>
                        <th scope="col" className="num">
                          {t("usage.minutes")}
                        </th>
                        <th scope="col">{t("usage.percent")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {usage.seats.length === 0 ? (
                        <tr>
                          <td colSpan={3}>{t("common.empty")}</td>
                        </tr>
                      ) : (
                        usage.seats.map((s) => (
                          <tr key={s.seatId ?? "pooled"}>
                            <th scope="row">{who(s.seatId)}</th>
                            <td className="num">{s.activeMinutes.toFixed(1)}</td>
                            <td>
                              <QuotaBar percent={s.percentUsed} exhausted={s.exhausted} label={`${t("usage.percent")}: ${who(s.seatId)}`} />
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </section>
              <section aria-labelledby="by-day">
                <h2 id="by-day">{t("usage.byDay")}</h2>
                <p className="hint">{t("usage.dayNote")}</p>
                <div className="table-wrap">
                  <table>
                    <caption className="visually-hidden">{t("usage.byDay")}</caption>
                    <thead>
                      <tr>
                        <th scope="col">{t("usage.day")}</th>
                        <th scope="col" className="num">
                          {t("usage.sessions")}
                        </th>
                        <th scope="col" className="num">
                          {t("usage.actions")}
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {days.length === 0 ? (
                        <tr>
                          <td colSpan={3}>{t("common.empty")}</td>
                        </tr>
                      ) : (
                        days.map((d) => (
                          <tr key={d.day}>
                            <th scope="row">{d.day}</th>
                            <td className="num">{d.sessions}</td>
                            <td className="num">{d.actions}</td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </section>
            </>
          );
        }}
      </Async>
    </>
  );
}
