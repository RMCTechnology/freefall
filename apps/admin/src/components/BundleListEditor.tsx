import { useId, useState, type KeyboardEvent } from "react";
import { useI18n } from "../i18n.tsx";
import { parseBundleId } from "../lib/policy.ts";

/** Editable list of macOS bundle identifiers with validation. */
export function BundleListEditor({ title, help, values, onChange }: { title: string; help: string; values: string[]; onChange: (next: string[]) => void }) {
  const { t } = useI18n();
  const id = useId();
  const [text, setText] = useState("");
  const [problem, setProblem] = useState<"invalid" | "duplicate" | undefined>(undefined);

  const add = () => {
    const parsed = parseBundleId(text);
    if (!parsed.ok) return setProblem("invalid");
    if (values.some((v) => v.toLowerCase() === parsed.value.toLowerCase())) return setProblem("duplicate");
    onChange([...values, parsed.value]);
    setText("");
    setProblem(undefined);
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      add();
    }
  };

  return (
    <fieldset className="list-editor">
      <legend>{title}</legend>
      <p id={`${id}-help`} className="hint">
        {help}
      </p>
      <div className="row">
        <div className="field grow">
          <label htmlFor={`${id}-in`}>{t("policy.bundleLabel")}</label>
          <input
            id={`${id}-in`}
            type="text"
            value={text}
            placeholder="com.apple.mail"
            autoComplete="off"
            spellCheck={false}
            aria-describedby={`${id}-help${problem !== undefined ? ` ${id}-err` : ""}`}
            aria-invalid={problem !== undefined}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={onKey}
          />
        </div>
        <button type="button" className="btn field-end" onClick={add}>
          {t("common.add")}
        </button>
      </div>
      {problem !== undefined && (
        <p id={`${id}-err`} className="field-error" role="alert">
          {problem === "invalid" ? t("policy.bundleInvalid") : t("policy.bundleDuplicate")}
        </p>
      )}
      {values.length === 0 ? (
        <p className="hint">{t("policy.listEmpty")}</p>
      ) : (
        <ul className="chips">
          {values.map((v) => (
            <li key={v} className="chip">
              <code>{v}</code>
              <button type="button" className="chip-remove" aria-label={t("policy.removeApp", { app: v })} onClick={() => onChange(values.filter((x) => x !== v))}>
                <span aria-hidden="true">×</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </fieldset>
  );
}
