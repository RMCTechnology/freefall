/**
 * Conservative risk re-classification for recipe steps.
 *
 * The server-side safety layer remains the authority at run time. This module
 * only ever RAISES the recorded risk of a step (never lowers it), so a
 * hand-edited or imported recipe cannot downgrade a "send" click to "none"
 * and sneak past the confirmation pause (FR-14).
 */
import type { ActionClass, RecipeStep, RiskCategory } from "@freefall/protocol";
import { isHardBlocked, requiresConfirmation } from "@freefall/protocol";
import { fold } from "./text.ts";

const KEYWORDS: Array<{ risk: RiskCategory; words: string[] }> = [
  { risk: "credential", words: ["password", "passcode", "sifre", "parola", "pin code", "one time code", "otp", "2fa code"] },
  { risk: "payment", words: ["card number", "cvv", "cvc", "iban", "kart numarasi", "security code"] },
  { risk: "delete", words: ["delete", "remove", "erase", "empty trash", "sil", "kaldir", "sill"] },
  { risk: "purchase", words: ["buy", "purchase", "place order", "pay now", "pay", "checkout", "satin al", "siparis ver", "ode", "odeme yap"] },
  { risk: "publish", words: ["publish", "post", "tweet", "share publicly", "yayinla", "paylas"] },
  { risk: "send", words: ["send", "reply", "forward", "gonder", "yanitla", "ilet"] },
  { risk: "submit", words: ["submit", "apply", "confirm", "finish", "basvur", "onayla", "tamamla", "kaydi gonder"] },
  { risk: "settings_change", words: ["change setting", "enable", "disable", "turn off", "turn on", "ayari degistir"] },
];

const SEVERITY: Record<RiskCategory, number> = {
  none: 0,
  settings_change: 1,
  publish: 2,
  send: 2,
  submit: 2,
  delete: 3,
  purchase: 3,
  payment: 4,
  credential: 4,
};

function hasWord(haystack: string, word: string): boolean {
  return ` ${haystack} `.includes(` ${word} `);
}

/** Risk implied by the human-readable text of a step (description, locator labels, menu path). Never returns less than `none`. */
export function inferRiskFromText(texts: Array<string | undefined>): RiskCategory {
  const folded = texts.filter((t): t is string => t !== undefined && t !== "").map(fold).join(" | ");
  let best: RiskCategory = "none";
  for (const { risk, words } of KEYWORDS) {
    if (words.some((w) => hasWord(folded, fold(w))) && SEVERITY[risk] > SEVERITY[best]) best = risk;
  }
  return best;
}

/** The more severe of two risk categories. */
export function maxRisk(a: RiskCategory, b: RiskCategory): RiskCategory {
  return SEVERITY[b] > SEVERITY[a] ? b : a;
}

/** Texts of a step that describe what it does to the user (never typed content). */
function stepTexts(step: RecipeStep): Array<string | undefined> {
  const texts: Array<string | undefined> = [];
  for (const loc of Object.values(step.locators)) {
    texts.push(loc.label);
    if (loc.path !== undefined) texts.push(loc.path[loc.path.length - 1]);
  }
  if (step.action.type === "menu") texts.push(step.action.path[step.action.path.length - 1]);
  // Typing text is data, not an intent; only action-like steps are inspected by description.
  if (step.action.type === "click" || step.action.type === "browser.click") texts.push(step.description);
  return texts;
}

/** Return a copy of the step whose risk and class are at least as strict as its content implies. */
export function hardenStep(step: RecipeStep): RecipeStep {
  const inferred = inferRiskFromText(stepTexts(step));
  const riskCategory = maxRisk(step.riskCategory, inferred);
  let actionClass: ActionClass = step.actionClass;
  if ((requiresConfirmation(riskCategory) || isHardBlocked(riskCategory)) && actionClass !== "irreversible") actionClass = "irreversible";
  if (riskCategory === step.riskCategory && actionClass === step.actionClass) return step;
  return { ...step, riskCategory, actionClass };
}
