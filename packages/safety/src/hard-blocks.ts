/**
 * Hard blocks: things the agent never does, whatever the user or the policy
 * says. It hands control to the user instead (BRD, "Safety, control and
 * compliance"):
 *
 * - typing into secure fields or fields labelled as passwords, PINs, CVVs,
 *   one-time codes;
 * - typing card numbers, bank account numbers (IBAN) or government ids
 *   (UK NI number, TC Kimlik No, US SSN, passports where labelled);
 * - solving CAPTCHAs;
 * - executing payments or trades.
 *
 * This module holds the block model, the user-facing messages (EN and TR) and
 * the input-based detection. Label-based payment/trade detection lives in the
 * classifier, which attaches a {@link HardBlock} to its result.
 */
import type { Action, Lang, TargetInfo } from "@freefall/protocol";
import {
  CAPTCHA_PATTERN,
  CREDENTIAL_FIELD_LABELS,
  GOVERNMENT_ID_FIELD_LABELS,
  PASSPORT_FIELD_LABELS,
  PAYMENT_FIELD_LABELS,
} from "./lexicon.ts";
import { isSecureField, isToggle, normalizeRole } from "./roles.ts";
import { fold, matchAny, tokenize } from "./text.ts";
import { findSensitiveData, type SensitiveKind } from "./validators.ts";

/** What was blocked. */
export type HardBlockKind =
  | "secure_field"
  | "credential_field"
  | "secret_text"
  | "card_number"
  | "bank_account"
  | "payment_field"
  | "government_id"
  | "captcha"
  | "payment"
  | "trade"
  | "credential_app";

/** A hard block: the action is never executed and control goes back to the user. */
export interface HardBlock {
  kind: HardBlockKind;
  /** Protocol risk category the block maps to (both are in `HARD_BLOCKED_RISKS`). */
  riskCategory: "credential" | "payment";
  /** Stable rule id, e.g. `hard.card_number` (fits `guard.veto.ruleId`). */
  ruleId: string;
  /** Content-free technical reason in English, safe for audit logs. */
  reason: string;
  /** What to tell the user, in both supported languages. */
  message: Record<Lang, string>;
  /** Kinds of sensitive data found in the typed text, when that caused the block. */
  detected?: SensitiveKind[];
}

interface BlockTemplate {
  riskCategory: "credential" | "payment";
  reason: string;
  en: string;
  tr: string;
}

const TEMPLATES: Readonly<Record<HardBlockKind, BlockTemplate>> = {
  secure_field: {
    riskCategory: "credential",
    reason: "typing into a secure (password) field",
    en: "I never type passwords. Please enter it yourself, then tell me to continue.",
    tr: "Parolaları asla ben yazmam. Lütfen kendiniz girin, sonra devam etmemi söyleyin.",
  },
  credential_field: {
    riskCategory: "credential",
    reason: "typing into a field labelled as a password, PIN or security code",
    en: "I never type passwords, PINs or security codes. Please enter it yourself, then tell me to continue.",
    tr: "Şifre, PIN veya güvenlik kodlarını asla ben yazmam. Lütfen kendiniz girin, sonra devam etmemi söyleyin.",
  },
  secret_text: {
    riskCategory: "credential",
    reason: "typed text contains a secret key or access token",
    en: "That looks like a secret key or access token, which I never type. Please enter it yourself.",
    tr: "Bu bir gizli anahtar veya erişim belirtecine benziyor; bunları asla ben yazmam. Lütfen kendiniz girin.",
  },
  card_number: {
    riskCategory: "payment",
    reason: "typed text contains a payment card number",
    en: "I never type card numbers. Please enter your card details yourself, then tell me to continue.",
    tr: "Kart numaralarını asla ben yazmam. Lütfen kart bilgilerinizi kendiniz girin, sonra devam etmemi söyleyin.",
  },
  bank_account: {
    riskCategory: "payment",
    reason: "typed text contains a bank account number (IBAN)",
    en: "I never type bank account numbers. Please enter the IBAN yourself, then tell me to continue.",
    tr: "Banka hesap numaralarını asla ben yazmam. Lütfen IBAN'ı kendiniz girin, sonra devam etmemi söyleyin.",
  },
  payment_field: {
    riskCategory: "payment",
    reason: "typing into a card or bank-account field",
    en: "I never fill in card or bank details. Please enter them yourself, then tell me to continue.",
    tr: "Kart veya banka bilgilerini asla ben doldurmam. Lütfen kendiniz girin, sonra devam etmemi söyleyin.",
  },
  government_id: {
    riskCategory: "credential",
    reason: "typing a government identity number",
    en: "I never type government ID numbers such as a National Insurance, Social Security, TC Kimlik or passport number. Please enter it yourself.",
    tr: "TC Kimlik, pasaport veya sosyal güvenlik numarası gibi resmi kimlik numaralarını asla ben yazmam. Lütfen kendiniz girin.",
  },
  captcha: {
    riskCategory: "credential",
    reason: "solving a CAPTCHA or human-verification challenge",
    en: "I can't solve CAPTCHAs. Please complete the verification yourself, then tell me to continue.",
    tr: "CAPTCHA çözemem. Lütfen doğrulamayı kendiniz tamamlayın, sonra devam etmemi söyleyin.",
  },
  payment: {
    riskCategory: "payment",
    reason: "executing a payment or money transfer",
    en: "I never make payments or transfers. Please review and complete the payment yourself.",
    tr: "Ödeme veya para transferini asla ben yapmam. Lütfen ödemeyi kendiniz kontrol edip tamamlayın.",
  },
  trade: {
    riskCategory: "payment",
    reason: "executing a trade",
    en: "I never place trades. Please review and place the order yourself.",
    tr: "Alım satım emirlerini asla ben vermem. Lütfen emri kendiniz kontrol edip verin.",
  },
  credential_app: {
    riskCategory: "credential",
    reason: "controlling a password manager or keychain",
    en: "I don't open or control password managers. Please do this step yourself.",
    tr: "Parola yöneticilerini açmam veya kullanmam. Lütfen bu adımı kendiniz yapın.",
  },
};

/** Every hard-block kind. */
export const HARD_BLOCK_KINDS = Object.keys(TEMPLATES) as HardBlockKind[];

/** Build the {@link HardBlock} for a kind. */
export function hardBlock(kind: HardBlockKind, detected?: SensitiveKind[]): HardBlock {
  const t = TEMPLATES[kind];
  const block: HardBlock = {
    kind,
    riskCategory: t.riskCategory,
    ruleId: `hard.${kind}`,
    reason: t.reason,
    message: { en: t.en, tr: t.tr },
  };
  if (detected !== undefined && detected.length > 0) block.detected = detected;
  return block;
}

/** User-facing message for a block in one language. */
export function hardBlockMessage(block: HardBlock, lang: Lang): string {
  return block.message[lang];
}

/** Which kind of sensitive field a label describes, if any. */
export type SensitiveFieldKind = "credential_field" | "payment_field" | "government_id";

/**
 * Classify a field label (EN/TR) as a secret, payment or government-id field.
 * `Password`, `Şifre`, `Parola`, `PIN`, `CVV`, `Kart Numarası`, `IBAN`,
 * `TC Kimlik No`, `Passport number` and friends.
 */
export function sensitiveFieldKind(label: string | undefined): SensitiveFieldKind | undefined {
  if (label === undefined || label.trim() === "") return undefined;
  const tokens = tokenize(label);
  if (matchAny(tokens, PAYMENT_FIELD_LABELS)) return "payment_field";
  if (matchAny(tokens, CREDENTIAL_FIELD_LABELS)) return "credential_field";
  if (matchAny(tokens, GOVERNMENT_ID_FIELD_LABELS) || matchAny(tokens, PASSPORT_FIELD_LABELS)) return "government_id";
  return undefined;
}

/** True if text (a label or nearby context) marks a CAPTCHA / human-verification challenge. */
export function isCaptchaText(text: string | undefined): boolean {
  return text !== undefined && text !== "" && CAPTCHA_PATTERN.test(fold(text));
}

const SENSITIVE_TO_BLOCK: Readonly<Record<SensitiveKind, HardBlockKind>> = {
  card_number: "card_number",
  iban: "bank_account",
  uk_nino: "government_id",
  tr_tckn: "government_id",
  us_ssn: "government_id",
  secret_token: "secret_text",
};

/** Hard block caused by the content of a text the agent would type or send, if any. */
export function hardBlockForText(text: string | undefined): HardBlock | undefined {
  if (text === undefined || text === "") return undefined;
  const matches = findSensitiveData(text);
  if (matches.length === 0) return undefined;
  const kinds = [...new Set(matches.map((m) => m.kind))];
  // Payment data outranks identity data when both are present.
  const primary = kinds.find((k) => k === "card_number") ?? kinds.find((k) => k === "iban") ?? kinds[0]!;
  return hardBlock(SENSITIVE_TO_BLOCK[primary], kinds);
}

/** Hard block caused by the field the agent would type into, if any. */
export function hardBlockForField(field: TargetInfo | undefined): HardBlock | undefined {
  if (field === undefined) return undefined;
  if (isSecureField(field)) return hardBlock("secure_field");
  const kind = sensitiveFieldKind(field.label);
  return kind === undefined ? undefined : hardBlock(kind);
}

/** Elements relevant to input-based hard blocks. */
export interface HardBlockContext {
  /** Element the action lands on. */
  target?: TargetInfo | undefined;
  /** Element holding keyboard focus. */
  focused?: TargetInfo | undefined;
  /** Planner's description of the step (used only for CAPTCHA detection when the target is unlabelled). */
  description?: string | undefined;
}

const TEXT_ENTRY_MODIFIERS = new Set(["shift", "alt", "fn", "capslock"]);

/** True if a key chord enters text: a printable key with at most shift/alt, or paste. */
export function keyChordEntersText(keys: readonly string[]): boolean {
  const lower = keys.map((k) => k.toLowerCase());
  const mods: string[] = lower.filter((k) => k === "cmd" || k === "ctrl" || k === "alt" || k === "shift" || k === "fn");
  const mains = lower.filter((k) => !mods.includes(k));
  if (mains.length === 0) return false;
  const isPaste = mods.includes("cmd") && mains.includes("v");
  if (isPaste) return true;
  if (mods.some((m) => !TEXT_ENTRY_MODIFIERS.has(m))) return false;
  return mains.some((k) => Array.from(k).length === 1 || k === "space");
}

function captchaBlock(action: Action, ctx: HardBlockContext): HardBlock | undefined {
  const target = ctx.target ?? (action.type === "key" || action.type === "type" ? ctx.focused : undefined);
  const interacts =
    action.type === "click" ||
    action.type === "browser.click" ||
    action.type === "type" ||
    action.type === "browser.fill" ||
    action.type === "key" ||
    action.type === "drag";
  if (!interacts) return undefined;
  if (target !== undefined) {
    if (isCaptchaText(target.label)) return hardBlock("captcha");
    const unlabelled = target.label === undefined || target.label.trim() === "";
    const entersText = action.type === "type" || action.type === "browser.fill";
    const frameLike = ["iframe", "frame", "webarea", "image", "img", "canvas"].includes(normalizeRole(target.role));
    if (isCaptchaText(target.context) && (unlabelled || entersText || isToggle(target) || frameLike)) return hardBlock("captcha");
  }
  if ((target === undefined || target.label === undefined || target.label.trim() === "") && isCaptchaText(ctx.description)) {
    return hardBlock("captcha");
  }
  return undefined;
}

/**
 * Detect input-based hard blocks for an action: secure and sensitive fields,
 * sensitive data in typed text, script sources or URLs, and CAPTCHAs.
 * Returns `undefined` when none applies. Payment/trade blocks that depend on
 * what a button does are produced by `classifyAction`.
 */
export function findInputHardBlock(action: Action, ctx: HardBlockContext = {}): HardBlock | undefined {
  const captcha = captchaBlock(action, ctx);
  if (captcha) return captcha;

  switch (action.type) {
    case "type": {
      const field = ctx.target ?? ctx.focused;
      return hardBlockForField(field) ?? hardBlockForText(action.text);
    }
    case "browser.fill":
      return hardBlockForField(ctx.target) ?? hardBlockForText(action.value);
    case "key": {
      if (!keyChordEntersText(action.keys)) return undefined;
      return hardBlockForField(ctx.focused ?? ctx.target);
    }
    case "script":
      return hardBlockForText(action.source) ?? hardBlockForText(action.input);
    case "browser.navigate":
      return hardBlockForText(safeDecode(action.url));
    default:
      return undefined;
  }
}

function safeDecode(url: string): string {
  try {
    return decodeURIComponent(url);
  } catch {
    return url;
  }
}
