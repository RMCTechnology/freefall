import { describe, expect, it } from "vitest";
import { HARD_BLOCKED_RISKS, isHardBlocked, type TargetInfo } from "@freefall/protocol";
import {
  HARD_BLOCK_KINDS,
  checkHardBlock,
  classifyAction,
  findInputHardBlock,
  hardBlock,
  hardBlockForText,
  hardBlockMessage,
  isCaptchaText,
  keyChordEntersText,
  sensitiveFieldKind,
  type HardBlockKind,
} from "../src/index.ts";
import { SAFARI, act, button, click, key, textField, typeText } from "./helpers.ts";

describe("hard block model", () => {
  it.each(HARD_BLOCK_KINDS)("%s has EN and TR messages and a hard-blocked risk category", (kind) => {
    const b = hardBlock(kind);
    expect(b.ruleId).toBe(`hard.${kind}`);
    expect(b.ruleId.length).toBeLessThanOrEqual(64);
    expect(b.message.en.length).toBeGreaterThan(10);
    expect(b.message.tr.length).toBeGreaterThan(10);
    expect(b.message.en).not.toBe(b.message.tr);
    expect(b.message.en.length).toBeLessThanOrEqual(500);
    expect(b.message.tr.length).toBeLessThanOrEqual(500);
    expect(isHardBlocked(b.riskCategory)).toBe(true);
    expect(HARD_BLOCKED_RISKS).toContain(b.riskCategory);
    expect(hardBlockMessage(b, "tr")).toBe(b.message.tr);
  });
});

describe("sensitive field labels (EN/TR)", () => {
  it.each([
    ["Password", "credential_field"],
    ["password", "credential_field"],
    ["Confirm password", "credential_field"],
    ["Şifre", "credential_field"],
    ["ŞİFRE", "credential_field"],
    ["Şifreniz", "credential_field"],
    ["Şifre Tekrar", "credential_field"],
    ["Parola", "credential_field"],
    ["Parolanız", "credential_field"],
    ["PIN", "credential_field"],
    ["PIN Kodu", "credential_field"],
    ["Passcode", "credential_field"],
    ["One-time code", "credential_field"],
    ["Verification code", "credential_field"],
    ["Doğrulama Kodu", "credential_field"],
    ["SMS Kodu", "credential_field"],
    ["Security answer", "credential_field"],
    ["API key", "credential_field"],
    ["CVV", "payment_field"],
    ["CVC", "payment_field"],
    ["Card number", "payment_field"],
    ["Credit card", "payment_field"],
    ["Kart Numarası", "payment_field"],
    ["Kredi Kartı No", "payment_field"],
    ["Son Kullanma Tarihi", "payment_field"],
    ["Güvenlik Kodu", "credential_field"],
    ["IBAN", "payment_field"],
    ["Account number", "payment_field"],
    ["Hesap Numarası", "payment_field"],
    ["Sort code", "payment_field"],
    ["Routing number", "payment_field"],
    ["SSN", "government_id"],
    ["Social Security Number", "government_id"],
    ["National Insurance number", "government_id"],
    ["NI number", "government_id"],
    ["T.C. Kimlik No", "government_id"],
    ["TC Kimlik Numarası", "government_id"],
    ["TCKN", "government_id"],
    ["Kimlik Numaranız", "government_id"],
    ["Passport number", "government_id"],
    ["Pasaport No", "government_id"],
    ["Driving licence number", "government_id"],
    ["Ehliyet No", "government_id"],
  ])("%j -> %s", (label, kind) => {
    expect(sensitiveFieldKind(label)).toBe(kind);
  });

  it.each(["Subject:", "To:", "Full name", "Ad Soyad", "E-posta", "Search", "Phone", "Telefon", "Message body", "Address", "Adres", "Pinterest board", "City", "Company", "", undefined])(
    "%j is not sensitive",
    (label) => {
      expect(sensitiveFieldKind(label)).toBeUndefined();
    },
  );
});

describe("typing into sensitive fields is hard-blocked", () => {
  const cases: [string, TargetInfo, HardBlockKind][] = [
    ["secure AX field", { source: "ax", role: "AXTextField", secure: true }, "secure_field"],
    ["AXSecureTextField role", { source: "ax", role: "AXSecureTextField" }, "secure_field"],
    ["DOM password input", { source: "dom", role: "textbox", inputType: "password", label: "Enter it" }, "secure_field"],
    ["field labelled Password", textField("Password"), "credential_field"],
    ["field labelled Şifre", textField("Şifre"), "credential_field"],
    ["field labelled Parola", textField("Parola"), "credential_field"],
    ["field labelled PIN", textField("PIN"), "credential_field"],
    ["field labelled CVV", textField("CVV"), "payment_field"],
    ["field labelled Kart Numarası", textField("Kart Numarası"), "payment_field"],
    ["field labelled IBAN", textField("IBAN"), "payment_field"],
    ["field labelled TC Kimlik No", textField("TC Kimlik No"), "government_id"],
    ["field labelled Passport number", textField("Passport number"), "government_id"],
    ["field labelled Pasaport No", textField("Pasaport No"), "government_id"],
    ["field labelled SSN", textField("SSN"), "government_id"],
  ];

  it.each(cases)("type into %s", (_n, target, kind) => {
    const c = classifyAction(typeText("anything"), { app: SAFARI, target });
    expect(c.hardBlock?.kind).toBe(kind);
    expect(c.actionClass).toBe("irreversible");
    expect(isHardBlocked(c.riskCategory)).toBe(true);
  });

  it.each(cases)("browser.fill into %s", (_n, target, kind) => {
    expect(checkHardBlock(act({ type: "browser.fill", ref: "d1", value: "x" }), { target })?.kind).toBe(kind);
  });

  it.each(cases)("untargeted type while %s has focus", (_n, focused, kind) => {
    expect(checkHardBlock(typeText("x"), { focused })?.kind).toBe(kind);
  });

  it.each(cases)("key press and paste while %s has focus", (_n, focused, kind) => {
    expect(checkHardBlock(key("a"), { focused })?.kind).toBe(kind);
    expect(checkHardBlock(key("shift", "a"), { focused })?.kind).toBe(kind);
    expect(checkHardBlock(key("cmd", "v"), { focused })?.kind).toBe(kind);
  });

  it("navigation keys in a secure field are not blocked; clicking it is not blocked", () => {
    const focused: TargetInfo = { source: "ax", role: "AXSecureTextField", secure: true, label: "Password" };
    expect(checkHardBlock(key("tab"), { focused })).toBeUndefined();
    expect(checkHardBlock(key("escape"), { focused })).toBeUndefined();
    expect(checkHardBlock(key("cmd", "a"), { focused })).toBeUndefined();
    expect(checkHardBlock(click(), { target: focused })).toBeUndefined();
  });

  it("keyChordEntersText", () => {
    expect(keyChordEntersText(["a"])).toBe(true);
    expect(keyChordEntersText(["shift", "1"])).toBe(true);
    expect(keyChordEntersText(["space"])).toBe(true);
    expect(keyChordEntersText(["cmd", "v"])).toBe(true);
    expect(keyChordEntersText(["cmd", "c"])).toBe(false);
    expect(keyChordEntersText(["tab"])).toBe(false);
    expect(keyChordEntersText(["cmd"])).toBe(false);
  });
});

describe("typing sensitive data anywhere is hard-blocked", () => {
  it.each([
    ["4111 1111 1111 1111", "card_number", "payment"],
    ["My card is 5555555555554444 exp 12/29", "card_number", "payment"],
    ["378282246310005", "card_number", "payment"],
    ["TR33 0006 1005 1978 6457 8413 26", "bank_account", "payment"],
    ["IBAN: GB82WEST12345698765432", "bank_account", "payment"],
    ["10000000146", "government_id", "credential"],
    ["TC: 10000000146", "government_id", "credential"],
    ["AB 12 34 56 C", "government_id", "credential"],
    ["078-05-1120", "government_id", "credential"],
    ["sk-abcdefghijklmnopqrstuvwxyz123456", "secret_text", "credential"],
    ["ghp_abcdefghijklmnopqrstuvwxyz0123456789", "secret_text", "credential"],
  ] as [string, HardBlockKind, string][])("%j -> %s", (text, kind, risk) => {
    const viaType = classifyAction(typeText(text), { target: textField("Notes") });
    expect(viaType.hardBlock?.kind).toBe(kind);
    expect(viaType.riskCategory).toBe(risk);
    expect(viaType.hardBlock?.detected?.length).toBeGreaterThan(0);
    expect(checkHardBlock(act({ type: "browser.fill", ref: "d2", value: text }), {})?.kind).toBe(kind);
    expect(checkHardBlock(act({ type: "script", language: "applescript", source: `tell application "System Events" to keystroke "${text}"` }))?.kind).toBe(kind);
    expect(checkHardBlock(act({ type: "script", language: "shortcut", source: "Fill form", input: text }))?.kind).toBe(kind);
    expect(checkHardBlock(act({ type: "browser.navigate", url: `https://example.com/?q=${encodeURIComponent(text)}` }))?.kind).toBe(kind);
  });

  it.each([
    "4111 1111 1111 1112",
    "TR33 0006 1005 1978 6457 8413 27",
    "10000000147",
    "0532 123 45 67",
    "Meeting at 10:00 in room 4111",
    "Order 1234567890123452",
    "Hello, world",
    "",
  ])("ordinary text %j is not blocked", (text) => {
    expect(hardBlockForText(text)).toBeUndefined();
    expect(checkHardBlock(typeText(text), { target: textField("Notes") })).toBeUndefined();
  });

  it("card data outranks identity data when both are present", () => {
    expect(hardBlockForText("10000000146 and 4111 1111 1111 1111")?.kind).toBe("card_number");
  });
});

describe("CAPTCHA", () => {
  it.each([
    "I'm not a robot",
    "I’m not a robot",
    "reCAPTCHA",
    "hCaptcha checkbox",
    "Verify you are human",
    "Select all images with traffic lights",
    "Ben robot değilim",
    "Robot değilim",
    "İnsan olduğunuzu doğrulayın",
    "Güvenlik doğrulaması",
    "Resimdeki karakterleri girin",
  ])("%j is a CAPTCHA", (label) => {
    expect(isCaptchaText(label)).toBe(true);
    const c = classifyAction(click(), { target: { source: "dom", role: "checkbox", label } });
    expect(c.hardBlock?.kind).toBe("captcha");
    expect(c.actionClass).toBe("irreversible");
    expect(checkHardBlock(act({ type: "browser.click", ref: "d4" }), { target: { source: "dom", role: "checkbox", label } })?.kind).toBe("captcha");
  });

  it("blocks typing a CAPTCHA answer and unlabelled widgets inside a CAPTCHA context", () => {
    expect(checkHardBlock(typeText("xk4f9"), { target: { source: "dom", role: "textbox", label: "Answer", context: "Enter the characters shown: CAPTCHA" } })?.kind).toBe("captcha");
    expect(checkHardBlock(click(), { target: { source: "dom", role: "checkbox", context: "reCAPTCHA" } })?.kind).toBe("captcha");
    expect(checkHardBlock(act({ type: "click", target: { point: { x: 1, y: 2 } } }), { description: "Tick the I'm not a robot box" })?.kind).toBe("captcha");
  });

  it("does not block unrelated labelled buttons on a page that also has a CAPTCHA", () => {
    expect(checkHardBlock(click(), { target: button("Back", "Please complete the reCAPTCHA") })).toBeUndefined();
    expect(isCaptchaText("Capture screenshot")).toBe(false);
    expect(isCaptchaText(undefined)).toBe(false);
  });
});

describe("payments and trades", () => {
  it.each(["Pay now", "Öde", "Ödemeyi Tamamla", "Send money", "Para Gönder", "Havale Yap", "Confirm payment"])("clicking %j is a payment hard block", (label) => {
    const c = classifyAction(click(), { target: button(label) });
    expect(c.hardBlock?.kind).toBe("payment");
    expect(c.riskCategory).toBe("payment");
  });

  it.each([
    ["Buy", "AAPL shares market order"],
    ["Sell", "Crypto trading"],
    ["Sat", "Hisse senedi"],
    ["Al", "BIST hisse emir"],
    ["Place trade", "Portfolio"],
    ["Confirm", "Limit order — 10 shares of MSFT"],
  ])("clicking %j in a trading context (%s) is a trade hard block", (label, context) => {
    const c = classifyAction(click(), { target: button(label, context) });
    expect(c.hardBlock?.kind).toBe("trade");
    expect(c.riskCategory).toBe("payment");
  });

  it("findInputHardBlock ignores actions with no input", () => {
    expect(findInputHardBlock(act({ type: "scroll", dy: 10 }))).toBeUndefined();
    expect(findInputHardBlock(act({ type: "wait", ms: 10 }))).toBeUndefined();
    expect(findInputHardBlock(act({ type: "launch", appName: "Safari" }))).toBeUndefined();
  });
});
