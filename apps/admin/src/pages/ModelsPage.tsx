import { ModelConfig, type ModelKind, type Workspace } from "@freefall/protocol";
import { useState, type FormEvent } from "react";
import { Async, ErrorNotice, PageTitle, SuccessNotice } from "../components/common.tsx";
import { ModelRefEditor } from "../components/ModelRefEditor.tsx";
import { useAsync } from "../hooks.ts";
import { useI18n } from "../i18n.tsx";
import { configResidency } from "../lib/residency.ts";
import { useAdmin } from "../session.tsx";

const REQUIRED = ["planner", "guard", "voice"] as const;
/** Optional components and the required one whose settings seed them. */
const OPTIONAL = [
  ["tts", "voice"],
  ["injection", "guard"],
  ["vision", "planner"],
] as const;

/** Model provider per workspace: cloud, EU-hosted or on-prem endpoint, with a residency badge (FR-18). */
export function ModelsPage() {
  const { t } = useI18n();
  const { api, workspaceId } = useAdmin();
  const state = useAsync(async () => ({ workspace: await api.getWorkspace(workspaceId), providers: await api.providers() }), [api, workspaceId]);
  return (
    <>
      <PageTitle>{t("models.title")}</PageTitle>
      <Async state={state}>{({ workspace, providers }) => <ModelsForm workspace={workspace} providers={providers} />}</Async>
    </>
  );
}

function ModelsForm({ workspace, providers }: { workspace: Workspace; providers: Awaited<ReturnType<ReturnType<typeof useAdmin>["api"]["providers"]>> }) {
  const { t } = useI18n();
  const { api } = useAdmin();
  const [config, setConfig] = useState<ModelConfig>(workspace.modelConfig);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>(undefined);
  const [saved, setSaved] = useState(false);

  const change = (next: ModelConfig) => {
    setSaved(false);
    setConfig(next);
  };
  const level = configResidency(config, workspace.region);
  const missingEndpoint = Object.values(config).some((r) => r !== undefined && (r.hosting === "on_prem" || r.hosting === "eu_hosted") && r.endpoint === undefined);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(undefined);
    try {
      const parsed = ModelConfig.parse(config);
      await api.updateWorkspace(workspace.id, { modelConfig: parsed });
      setSaved(true);
    } catch (err) {
      setError(err);
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={submit} noValidate>
      <p className="hint">{t("models.help")}</p>
      <p className={`badge badge-${level === "unverified" ? "bad" : "good"}`} role="status">
        <strong>{t("models.residency")}:</strong> {t(`models.residency.${level}`, { region: workspace.region.toUpperCase() })}
      </p>
      {REQUIRED.map((kind) => (
        <ModelSection key={kind} kind={kind}>
          <ModelRefEditor idPrefix={`m-${kind}`} kind={kind} value={config[kind]} providers={providers} onChange={(v) => change({ ...config, [kind]: v })} />
        </ModelSection>
      ))}
      {OPTIONAL.map(([kind, seed]) => {
        const value = config[kind];
        return (
          <ModelSection key={kind} kind={kind}>
            <label className="check">
              <input
                type="checkbox"
                checked={value !== undefined}
                onChange={(e) => {
                  const next = { ...config };
                  if (e.target.checked) next[kind] = structuredClone(config[seed]);
                  else delete next[kind];
                  change(next);
                }}
              />
              {t("models.optional")}
            </label>
            {value !== undefined && <ModelRefEditor idPrefix={`m-${kind}`} kind={kind} value={value} providers={providers} onChange={(v) => change({ ...config, [kind]: v })} />}
          </ModelSection>
        );
      })}
      {error !== undefined && <ErrorNotice error={error} />}
      {saved && <SuccessNotice>{t("common.saved")}</SuccessNotice>}
      <button type="submit" className="btn btn-primary" disabled={saving || missingEndpoint}>
        {saving ? t("common.saving") : t("common.save")}
      </button>
    </form>
  );
}

function ModelSection({ kind, children }: { kind: ModelKind; children: React.ReactNode }) {
  const { t } = useI18n();
  return (
    <section className="card" aria-labelledby={`h-${kind}`}>
      <h2 id={`h-${kind}`}>{t(`models.kind.${kind as "planner" | "guard" | "voice" | "tts" | "injection" | "vision"}`)}</h2>
      {children}
    </section>
  );
}
