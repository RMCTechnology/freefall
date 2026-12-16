import type { ReactNode } from "react";
import { errorDetail, errorKey } from "../hooks.ts";
import { useI18n } from "../i18n.tsx";

/** Error banner announced to assistive tech, with an optional retry. */
export function ErrorNotice({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const { t } = useI18n();
  const detail = errorDetail(error);
  return (
    <div className="notice notice-error" role="alert">
      <p>
        {t(errorKey(error))}
        {detail !== undefined && <span className="notice-detail"> {detail}</span>}
      </p>
      {onRetry !== undefined && (
        <button type="button" className="btn" onClick={onRetry}>
          {t("common.retry")}
        </button>
      )}
    </div>
  );
}

/** Success message announced politely. */
export function SuccessNotice({ children }: { children: ReactNode }) {
  return (
    <p className="notice notice-ok" role="status">
      {children}
    </p>
  );
}

/** Loading indicator. */
export function Loading() {
  const { t } = useI18n();
  return (
    <p className="loading" role="status">
      {t("common.loading")}
    </p>
  );
}

/** Renders loading, error or content for an async state. */
export function Async<T>({ state, children }: { state: { data: T | undefined; error: unknown; loading: boolean; reload: () => void }; children: (data: T) => ReactNode }) {
  if (state.error !== undefined) return <ErrorNotice error={state.error} onRetry={state.reload} />;
  if (state.data === undefined) return <Loading />;
  return <>{children(state.data)}</>;
}

/** Page heading; the h1 receives focus on navigation for keyboard and screen reader users. */
export function PageTitle({ children }: { children: ReactNode }) {
  return (
    <h1 tabIndex={-1} id="page-title">
      {children}
    </h1>
  );
}
