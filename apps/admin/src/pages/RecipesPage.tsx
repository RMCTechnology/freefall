import { useState, type FormEvent } from "react";
import { Async, ErrorNotice, PageTitle, SuccessNotice } from "../components/common.tsx";
import { downloadBlob, useAsync } from "../hooks.ts";
import { useI18n } from "../i18n.tsx";
import { useAdmin } from "../session.tsx";

/** Shared workspace recipes: list, import (shared scope), export and delete (FR-16 admin side). */
export function RecipesPage() {
  const { t } = useI18n();
  const { api } = useAdmin();
  const state = useAsync(() => api.listRecipes(), [api]);
  const [json, setJson] = useState("");
  const [shared, setShared] = useState(true);
  const [error, setError] = useState<unknown>(undefined);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const [invalid, setInvalid] = useState(false);
  const [confirming, setConfirming] = useState<string | undefined>(undefined);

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

  const submit = (e: FormEvent) => {
    e.preventDefault();
    try {
      JSON.parse(json);
    } catch {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    void run(async () => {
      await api.importRecipe(json, shared ? "shared" : "user");
      setJson("");
      return t("recipes.imported");
    });
  };

  return (
    <>
      <PageTitle>{t("recipes.title")}</PageTitle>
      <p className="hint">{t("recipes.help")}</p>
      {error !== undefined && <ErrorNotice error={error} />}
      {notice !== undefined && <SuccessNotice>{notice}</SuccessNotice>}
      <Async state={state}>
        {(recipes) =>
          recipes.length === 0 ? (
            <p>{t("common.empty")}</p>
          ) : (
            <div className="table-wrap">
              <table>
                <caption className="visually-hidden">{t("recipes.title")}</caption>
                <thead>
                  <tr>
                    <th scope="col">{t("recipes.name")}</th>
                    <th scope="col" className="num">
                      {t("recipes.steps")}
                    </th>
                    <th scope="col">{t("recipes.params")}</th>
                    <th scope="col">{t("recipes.updated")}</th>
                    <th scope="col">{t("seats.actions")}</th>
                  </tr>
                </thead>
                <tbody>
                  {recipes.map((r) => (
                    <tr key={r.id}>
                      <th scope="row">
                        {r.name}
                        {r.description !== undefined && <div className="hint">{r.description}</div>}
                      </th>
                      <td className="num">{r.stepCount}</td>
                      <td>{r.params.map((p) => p.name).join(", ") || t("common.none")}</td>
                      <td>{new Date(r.updatedAt).toISOString().slice(0, 10)}</td>
                      <td className="actions">
                        {confirming === r.id ? (
                          <>
                            <span>{t("recipes.deleteConfirm", { name: r.name })}</span>
                            <button type="button" className="btn btn-danger" onClick={() => void run(async () => (setConfirming(undefined), await api.deleteRecipe(r.id), undefined))}>
                              {t("common.confirm")}
                            </button>
                            <button type="button" className="btn" onClick={() => setConfirming(undefined)}>
                              {t("common.cancel")}
                            </button>
                          </>
                        ) : (
                          <>
                            <button
                              type="button"
                              className="btn"
                              aria-label={t("recipes.exportOne", { name: r.name })}
                              onClick={() =>
                                void run(async () => {
                                  const f = await api.exportRecipe(r.id);
                                  downloadBlob(f.blob, f.filename);
                                  return undefined;
                                })
                              }
                            >
                              {t("common.export")}
                            </button>
                            <button type="button" className="btn btn-danger-outline" aria-label={t("recipes.deleteOne", { name: r.name })} onClick={() => setConfirming(r.id)}>
                              {t("common.delete")}
                            </button>
                          </>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        }
      </Async>
      <section className="card" aria-labelledby="imp-h">
        <h2 id="imp-h">{t("recipes.import")}</h2>
        <form onSubmit={submit} noValidate>
          <div className="field">
            <label htmlFor="imp-json">{t("recipes.importLabel")}</label>
            <textarea id="imp-json" rows={6} value={json} onChange={(e) => setJson(e.target.value)} spellCheck={false} aria-invalid={invalid} aria-describedby={invalid ? "imp-err" : undefined} />
            {invalid && (
              <p id="imp-err" className="field-error" role="alert">
                {t("recipes.importInvalid")}
              </p>
            )}
          </div>
          <label className="check">
            <input type="checkbox" checked={shared} onChange={(e) => setShared(e.target.checked)} />
            {t("recipes.importShared")}
          </label>
          <button type="submit" className="btn btn-primary" disabled={json.trim() === ""}>
            {t("recipes.importSubmit")}
          </button>
        </form>
      </section>
    </>
  );
}
