import { useEffect, useState, type ComponentType } from "react";
import { Loading } from "./components/common.tsx";
import { UI_LANGS, useI18n, type StringKey, type UiLang } from "./i18n.tsx";
import { AuditPage } from "./pages/AuditPage.tsx";
import { LoginPage } from "./pages/LoginPage.tsx";
import { ModelsPage } from "./pages/ModelsPage.tsx";
import { OverviewPage } from "./pages/OverviewPage.tsx";
import { PolicyPage } from "./pages/PolicyPage.tsx";
import { RecipesPage } from "./pages/RecipesPage.tsx";
import { SeatsPage } from "./pages/SeatsPage.tsx";
import { UsagePage } from "./pages/UsagePage.tsx";
import { useSessionContext } from "./session.tsx";

interface Route {
  path: string;
  label: StringKey;
  Page: ComponentType;
}

/** Console pages in navigation order. */
export const ROUTES_TABLE: readonly Route[] = [
  { path: "overview", label: "nav.overview", Page: OverviewPage },
  { path: "seats", label: "nav.seats", Page: SeatsPage },
  { path: "policy", label: "nav.policy", Page: PolicyPage },
  { path: "models", label: "nav.models", Page: ModelsPage },
  { path: "usage", label: "nav.usage", Page: UsagePage },
  { path: "audit", label: "nav.audit", Page: AuditPage },
  { path: "recipes", label: "nav.recipes", Page: RecipesPage },
];

function currentPath(): string {
  const p = window.location.hash.replace(/^#\/?/, "");
  return ROUTES_TABLE.some((r) => r.path === p) ? p : "overview";
}

/** Application shell: login gate, navigation and routed page. */
export function App() {
  const { session, restoring, signOut } = useSessionContext();
  const { t, lang, setLang } = useI18n();
  const [path, setPath] = useState(currentPath);

  useEffect(() => {
    const onHash = () => setPath(currentPath());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);

  // Move focus to the page heading after navigation.
  useEffect(() => {
    if (session !== undefined) document.getElementById("page-title")?.focus({ preventScroll: true });
  }, [path, session]);

  if (restoring) return <Loading />;
  if (session === undefined) return <LoginPage />;

  const route = ROUTES_TABLE.find((r) => r.path === path) ?? ROUTES_TABLE[0]!;
  const Page = route.Page;
  return (
    <div className="shell">
      <a className="skip-link" href="#main">
        {t("app.skip")}
      </a>
      <header className="topbar">
        <span className="brand">{t("app.name")}</span>
        <span className="workspace">{session.me.workspace.name}</span>
        <div className="topbar-actions">
          <label className="inline-label">
            <span>{t("common.language")}</span>
            <select value={lang} onChange={(e) => setLang(e.target.value as UiLang)}>
              {UI_LANGS.map((l) => (
                <option key={l} value={l}>
                  {l.toUpperCase()}
                </option>
              ))}
            </select>
          </label>
          <button type="button" className="btn" onClick={signOut}>
            {t("common.signOut")}
          </button>
        </div>
      </header>
      <nav className="sidebar" aria-label={t("nav.label")}>
        <ul>
          {ROUTES_TABLE.map((r) => (
            <li key={r.path}>
              <a href={`#/${r.path}`} aria-current={r.path === route.path ? "page" : undefined}>
                {t(r.label)}
              </a>
            </li>
          ))}
        </ul>
      </nav>
      <main id="main" className="content">
        <Page key={route.path} />
      </main>
    </div>
  );
}
