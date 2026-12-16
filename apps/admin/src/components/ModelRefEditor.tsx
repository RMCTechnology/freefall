import { ModelHosting, Region, type ModelKind, type ModelRef, type ProviderInfo } from "@freefall/protocol";
import { useI18n } from "../i18n.tsx";

const HOSTING = ModelHosting.options;
const REGIONS = Region.options;

/** Editor for one {@link ModelRef}: provider, model, hosting, endpoint, region and key variable. */
export function ModelRefEditor({ idPrefix, kind, value, providers, onChange }: { idPrefix: string; kind: ModelKind; value: ModelRef; providers: ProviderInfo[]; onChange: (next: ModelRef) => void }) {
  const { t } = useI18n();
  const provider = providers.find((p) => p.id === value.provider);
  const forKind = providers.filter((p) => p.kinds.includes(kind) || p.id === value.provider);
  const hostingOptions = provider !== undefined && provider.hosting.length > 0 ? HOSTING.filter((h) => provider.hosting.includes(h) || h === value.hosting) : HOSTING;
  const models = provider?.models.filter((m) => m.kinds.includes(kind)) ?? [];
  const needsEndpoint = value.hosting === "eu_hosted" || value.hosting === "on_prem" || provider?.requiresEndpoint === true;
  const set = (p: Partial<ModelRef>) => {
    const next: ModelRef = { ...value, ...p };
    for (const k of ["endpoint", "region", "apiKeyEnv"] as const) if (next[k] === undefined || next[k] === "") delete next[k];
    onChange(next);
  };

  return (
    <div className="form-grid">
      <div className="field">
        <label htmlFor={`${idPrefix}-provider`}>{t("models.provider")}</label>
        <select id={`${idPrefix}-provider`} value={value.provider} onChange={(e) => set({ provider: e.target.value })}>
          {forKind.map((p) => (
            <option key={p.id} value={p.id}>
              {p.displayName}
              {p.configured ? "" : ` (${t("models.notConfigured")})`}
            </option>
          ))}
          {provider === undefined && <option value={value.provider}>{value.provider}</option>}
        </select>
      </div>
      <div className="field">
        <label htmlFor={`${idPrefix}-model`}>{t("models.model")}</label>
        <input id={`${idPrefix}-model`} type="text" list={`${idPrefix}-models`} value={value.model} onChange={(e) => set({ model: e.target.value })} autoComplete="off" spellCheck={false} />
        <datalist id={`${idPrefix}-models`}>
          {models.map((m) => (
            <option key={m.id} value={m.id}>
              {m.displayName ?? m.id}
            </option>
          ))}
        </datalist>
      </div>
      <div className="field">
        <label htmlFor={`${idPrefix}-hosting`}>{t("models.hosting")}</label>
        <select id={`${idPrefix}-hosting`} value={value.hosting} onChange={(e) => set({ hosting: e.target.value as ModelRef["hosting"] })}>
          {hostingOptions.map((h) => (
            <option key={h} value={h}>
              {t(`models.hosting.${h}`)}
            </option>
          ))}
        </select>
      </div>
      <div className="field">
        <label htmlFor={`${idPrefix}-region`}>{t("models.region")}</label>
        <select id={`${idPrefix}-region`} value={value.region ?? ""} onChange={(e) => set({ region: e.target.value === "" ? undefined : (e.target.value as ModelRef["region"]) })}>
          <option value="">{t("models.regionAny")}</option>
          {REGIONS.map((r) => (
            <option key={r} value={r}>
              {r.toUpperCase()}
            </option>
          ))}
        </select>
      </div>
      {needsEndpoint && (
        <div className="field">
          <label htmlFor={`${idPrefix}-endpoint`}>{t("models.endpoint")}</label>
          <input id={`${idPrefix}-endpoint`} type="url" required value={value.endpoint ?? ""} placeholder="https://models.example.internal/v1" aria-invalid={value.endpoint === undefined} onChange={(e) => set({ endpoint: e.target.value })} />
          {value.endpoint === undefined && <p className="field-error">{t("models.endpointRequired")}</p>}
        </div>
      )}
      <div className="field">
        <label htmlFor={`${idPrefix}-key`}>{t("models.apiKeyEnv")}</label>
        <input id={`${idPrefix}-key`} type="text" pattern="[A-Z][A-Z0-9_]*" value={value.apiKeyEnv ?? ""} placeholder="FREEFALL_MODEL_KEY_ACME" onChange={(e) => set({ apiKeyEnv: e.target.value.toUpperCase() })} autoComplete="off" spellCheck={false} />
      </div>
    </div>
  );
}
