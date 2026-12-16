import { quotaLevel } from "../lib/usage.ts";
import { useI18n } from "../i18n.tsx";

/** Usage bar with the 50% and 90% warning states. The level is conveyed by text and icon, not colour alone. */
export function QuotaBar({ percent, exhausted, label }: { percent: number; exhausted?: boolean; label?: string }) {
  const { t } = useI18n();
  const level = quotaLevel(percent, exhausted);
  const icon = level === "ok" ? "" : level === "warn50" ? "! " : "!! ";
  return (
    <div className={`quota quota-${level}`}>
      <progress max={100} value={Math.min(100, Math.round(percent))} aria-label={label ?? t("quota.bar")}>
        {Math.round(percent)}%
      </progress>
      <p className="quota-text" role={level === "ok" ? undefined : "status"}>
        <span aria-hidden="true">{icon}</span>
        {t(`quota.${level}`)}
      </p>
    </div>
  );
}
