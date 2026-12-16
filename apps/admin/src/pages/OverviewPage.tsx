import { Async, PageTitle } from "../components/common.tsx";
import { QuotaBar } from "../components/QuotaBar.tsx";
import { useAsync } from "../hooks.ts";
import { useI18n } from "../i18n.tsx";
import { estimateMargin, hours, seatCounts } from "../lib/usage.ts";
import { useAdmin } from "../session.tsx";

const pence = (p: number): string => `£${(p / 100).toFixed(2)}`;
const num = (v: string | undefined, fallback: number): number => {
  const n = Number(v);
  return v !== undefined && Number.isFinite(n) && n >= 0 ? n : fallback;
};

/** Seats used, active hours against quota with warnings, and (internal admins only) gross margin. */
export function OverviewPage() {
  const { t } = useI18n();
  const { api, workspaceId, internal, me } = useAdmin();
  const state = useAsync(async () => {
    const [usage, seats] = await Promise.all([api.usage(workspaceId), api.listSeats(workspaceId)]);
    return { usage: usage.workspace, seats };
  }, [api, workspaceId]);

  return (
    <>
      <PageTitle>{t("overview.title")}</PageTitle>
      <Async state={state}>
        {({ usage, seats }) => {
          const counts = seatCounts(seats);
          const margin = internal
            ? estimateMargin({
                seats: counts.active,
                activeMinutes: usage.activeMinutes,
                plan: usage.plan,
                pricePerSeatPence: num(import.meta.env.VITE_PRICE_PER_SEAT_PENCE, 5900),
                cogsPerActiveHourPence: num(import.meta.env.VITE_COGS_PER_HOUR_PENCE, 80),
              })
            : undefined;
          const date = (ms: number) => new Date(ms).toISOString().slice(0, 10);
          return (
            <div className="cards">
              <section className="card" aria-labelledby="c-seats">
                <h2 id="c-seats">{t("overview.seats")}</h2>
                <p className="big">{counts.active}</p>
                <p>{t("overview.seatsDetail", { ...counts })}</p>
                <p className="hint">
                  {t("overview.plan")}: {me.workspace.plan} · {t("overview.region")}: {me.workspace.region.toUpperCase()}
                </p>
              </section>
              <section className="card card-wide" aria-labelledby="c-hours">
                <h2 id="c-hours">{t("overview.hours")}</h2>
                <p className="big">{hours(usage.activeMinutes)}</p>
                <p>{t("overview.hoursDetail", { used: hours(usage.activeMinutes), included: hours(usage.includedMinutes), percent: Math.round(usage.percentUsed) })}</p>
                <QuotaBar percent={usage.percentUsed} exhausted={usage.exhausted} />
                <p className="hint">{t("overview.period", { from: date(usage.periodStart), to: date(usage.periodEnd) })}</p>
              </section>
              {margin !== undefined && (
                <section className="card" aria-labelledby="c-margin">
                  <h2 id="c-margin">{t("overview.margin")}</h2>
                  <p className="big">{margin.ratio === undefined ? "n/a" : `${Math.round(margin.ratio * 100)}%`}</p>
                  <p>{t("overview.marginDetail", { revenue: pence(margin.revenuePence), cogs: pence(margin.cogsPence) })}</p>
                  <p className={`badge badge-${margin.band === "below_beta" ? "bad" : margin.band === "n/a" ? "neutral" : "good"}`}>
                    {margin.band === "below_beta" ? t("overview.marginBelow") : margin.band === "beta" ? t("overview.marginBeta") : margin.band === "launch" ? t("overview.marginLaunch") : t("overview.marginNone")}
                  </p>
                </section>
              )}
            </div>
          );
        }}
      </Async>
    </>
  );
}
