import { useState, type FormEvent } from "react";
import { ErrorNotice } from "../components/common.tsx";
import { useI18n } from "../i18n.tsx";
import { DEFAULT_GATEWAY_URL, NotAdminError, useSessionContext } from "../session.tsx";

/** Token sign-in. The token is verified with `GET /v1/me` and kept in tab-scoped storage only. */
export function LoginPage() {
  const { t, lang, setLang } = useI18n();
  const { signIn } = useSessionContext();
  const [baseUrl, setBaseUrl] = useState(DEFAULT_GATEWAY_URL);
  const [token, setToken] = useState("");
  const [error, setError] = useState<unknown>(undefined);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      await signIn(baseUrl.trim(), token.trim());
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  };

  return (
    <main className="login" id="main">
      <h1>{t("login.title")}</h1>
      <form onSubmit={submit} noValidate>
        <div className="field">
          <label htmlFor="gateway">{t("login.gateway")}</label>
          <input id="gateway" type="url" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} aria-describedby="gateway-hint" autoComplete="off" />
          <p id="gateway-hint" className="hint">
            {t("login.gatewayHint")}
          </p>
        </div>
        <div className="field">
          <label htmlFor="token">{t("login.token")}</label>
          <input id="token" type="password" required value={token} onChange={(e) => setToken(e.target.value)} aria-describedby="token-hint" autoComplete="off" />
          <p id="token-hint" className="hint">
            {t("login.tokenHint")}
          </p>
        </div>
        {error instanceof NotAdminError ? (
          <p className="notice notice-error" role="alert">
            {t("login.notAdmin")}
          </p>
        ) : (
          error !== undefined && <ErrorNotice error={error} />
        )}
        <div className="row">
          <button type="submit" className="btn btn-primary" disabled={busy || token.trim() === ""}>
            {t("login.submit")}
          </button>
          <label className="inline-label">
            <span>{t("common.language")}</span>
            <select value={lang} onChange={(e) => setLang(e.target.value as "en" | "tr")}>
              <option value="en">EN</option>
              <option value="tr">TR</option>
            </select>
          </label>
        </div>
      </form>
    </main>
  );
}
