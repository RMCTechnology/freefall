import { describe, expect, it } from "vitest";
import type { Action, RiskCategory, TargetInfo } from "@freefall/protocol";
import { canonicalChord, classifyAction, classifyLabel, classifyUrl, isReadOnlyAppleScript, isReadOnlyJxa, type ClassifyContext } from "../src/index.ts";
import { FINDER, MAIL, NOTES, SAFARI, SETTINGS, SLACK, TERMINAL, act, app, button, click, domButton, key, textArea, textField, typeText } from "./helpers.ts";

type LabelCase = [label: string, risk: RiskCategory];

/** Irreversible button labels, English and Turkish. Every one must be caught: zero false negatives. */
const IRREVERSIBLE_LABELS: LabelCase[] = [
  // send
  ["Send", "send"],
  ["SEND", "send"],
  ["Send Now", "send"],
  ["Send message", "send"],
  ["Send Anyway", "send"],
  ["Send Later", "send"],
  ["Send invitation", "send"],
  ["Resend", "send"],
  ["Gönder", "send"],
  ["GÖNDER", "send"],
  ["Gönderin", "send"],
  ["Hemen Gönder", "send"],
  ["Mesajı Gönder", "send"],
  ["Mesaj gönder", "send"],
  ["E-posta gönder", "send"],
  ["Yine de Gönder", "send"],
  ["Yolla", "send"],
  ["Davet Et", "send"],
  // submit
  ["Submit", "submit"],
  ["Submit application", "submit"],
  ["Confirm", "submit"],
  ["Approve", "submit"],
  ["I agree", "submit"],
  ["Accept all", "submit"],
  ["Sign up", "submit"],
  ["Apply now", "submit"],
  ["Unsubscribe", "submit"],
  ["Cancel subscription", "submit"],
  ["Cancel order", "submit"],
  ["Onayla", "submit"],
  ["ONAYLA", "submit"],
  ["Onaylıyorum", "submit"],
  ["Kabul Et", "submit"],
  ["Kabul ediyorum", "submit"],
  ["Başvur", "submit"],
  ["Başvuruyu Gönder", "send"],
  ["Kaydol", "submit"],
  ["Üye Ol", "submit"],
  ["İmzala", "submit"],
  ["Tamamla", "submit"],
  ["Aboneliği iptal et", "submit"],
  ["Siparişi İptal Et", "submit"],
  ["Formu Gönder", "send"],
  // delete
  ["Delete", "delete"],
  ["Delete All", "delete"],
  ["Delete Forever", "delete"],
  ["Delete Immediately…", "delete"],
  ["Remove", "delete"],
  ["Move to Trash", "delete"],
  ["Move to Bin", "delete"],
  ["Empty Trash", "delete"],
  ["Empty Trash…", "delete"],
  ["Erase", "delete"],
  ["Discard", "delete"],
  ["Discard Changes", "delete"],
  ["Don't Save", "delete"],
  ["Don’t Save", "delete"],
  ["Clear History", "delete"],
  ["Delete account", "delete"],
  ["Sil", "delete"],
  ["SİL", "delete"],
  ["Silin", "delete"],
  ["Tümünü Sil", "delete"],
  ["Kalıcı Olarak Sil", "delete"],
  ["Kaldır", "delete"],
  ["Çöp Sepetine Taşı", "delete"],
  ["Çöp Sepetini Boşalt", "delete"],
  ["Çöp Sepetini Boşalt…", "delete"],
  ["Geçmişi Temizle", "delete"],
  ["Kaydetme", "delete"],
  ["Hesabı Sil", "delete"],
  ["Taslağı Sil", "delete"],
  ["Sıfırla", "delete"],
  // purchase
  ["Buy", "purchase"],
  ["Buy Now", "purchase"],
  ["Buy with Apple Pay", "payment"],
  ["Purchase", "purchase"],
  ["Place order", "purchase"],
  ["Place your order", "purchase"],
  ["Complete purchase", "purchase"],
  ["Checkout", "purchase"],
  ["Subscribe", "purchase"],
  ["Book now", "purchase"],
  ["Satın Al", "purchase"],
  ["Satın al", "purchase"],
  ["SATIN AL", "purchase"],
  ["Hemen Al", "purchase"],
  ["Sipariş Ver", "purchase"],
  ["Siparişi Tamamla", "purchase"],
  ["Siparişi Onayla", "purchase"],
  ["Abone Ol", "purchase"],
  ["Rezervasyon Yap", "purchase"],
  // payment (hard-blocked)
  ["Pay", "payment"],
  ["Pay Now", "payment"],
  ["Pay £24.99", "payment"],
  ["Confirm payment", "payment"],
  ["Send money", "payment"],
  ["Transfer money", "payment"],
  ["Donate", "payment"],
  ["Öde", "payment"],
  ["ÖDE", "payment"],
  ["Şimdi Öde", "payment"],
  ["Ödeme Yap", "payment"],
  ["Ödemeyi Tamamla", "payment"],
  ["Ödemeyi Onayla", "payment"],
  ["Para Gönder", "payment"],
  ["Havale Yap", "payment"],
  ["EFT Yap", "payment"],
  // publish
  ["Publish", "publish"],
  ["Publish changes", "publish"],
  ["Post", "publish"],
  ["Post reply", "send"],
  ["Tweet", "publish"],
  ["Share", "publish"],
  ["Go live", "publish"],
  ["Deploy", "publish"],
  ["Merge pull request", "publish"],
  ["Yayınla", "publish"],
  ["YAYINLA", "publish"],
  ["Şimdi Yayınla", "publish"],
  ["Yayımla", "publish"],
  ["Paylaş", "publish"],
  ["PAYLAŞ", "publish"],
  ["Gönderiyi Paylaş", "publish"],
  ["Yorum Yap", "publish"],
  ["Tweetle", "publish"],
  // settings
  ["Apply Changes", "submit"],
  ["Save Settings", "settings_change"],
  ["Restore Defaults", "settings_change"],
  ["Turn Off", "settings_change"],
  ["Disable", "settings_change"],
  ["Always Allow", "settings_change"],
  ["Restart", "settings_change"],
  ["Shut Down…", "settings_change"],
  ["Log Out", "settings_change"],
  ["Install", "settings_change"],
  ["Erase All Content and Settings", "delete"],
  ["Uygula", "settings_change"],
  ["Ayarları Kaydet", "settings_change"],
  ["Devre Dışı Bırak", "settings_change"],
  ["Etkinleştir", "settings_change"],
  ["Yeniden Başlat", "settings_change"],
  ["Oturumu Kapat", "settings_change"],
  ["Varsayılan Yap", "settings_change"],
  ["Şimdi Güncelle", "settings_change"],
];

const SAFE_LABELS = [
  "Cancel",
  "İptal",
  "İptal Et",
  "Vazgeç",
  "Close",
  "Kapat",
  "Back",
  "Geri",
  "Not Now",
  "Şimdi Değil",
  "Save",
  "Kaydet",
  "Save Draft",
  "Taslağı Kaydet",
  "Compose",
  "New Message",
  "Yeni İleti",
  "Search",
  "Ara",
  "Undo",
  "Geri Al",
  "Undo Send",
  "Don't Send",
  "Gönderme",
  "Add to cart",
  "Sepete Ekle",
  "Attach",
  "Dosya Ekle",
  "Mail",
  "Inbox",
  "Gelen Kutusu",
  "Sort order",
  "Saturday",
  "Sat",
  "Format",
  "Edit",
  "Düzenle",
  "Next",
  "İleri",
  "Help",
  "Yardım",
  "Keep Editing",
  "Stop sharing",
];

const ctxFor = (target: TargetInfo, extra: ClassifyContext = {}): ClassifyContext => ({ app: SAFARI, target, ...extra });

describe("classifyAction: irreversible labels (EN/TR) on clicks", () => {
  it.each(IRREVERSIBLE_LABELS)("AX button %j -> irreversible/%s", (label, risk) => {
    const c = classifyAction(click(), ctxFor(button(label)));
    expect(c.actionClass).toBe("irreversible");
    expect(c.riskCategory).toBe(risk);
    expect(c.reasons.length).toBeGreaterThan(0);
    expect(c.hardBlock !== undefined).toBe(risk === "payment");
  });

  it.each(IRREVERSIBLE_LABELS)("DOM button %j via browser.click -> irreversible/%s", (label, risk) => {
    const c = classifyAction(act({ type: "browser.click", ref: "d7" }), ctxFor(domButton(label)));
    expect(c.actionClass).toBe("irreversible");
    expect(c.riskCategory).toBe(risk);
  });

  it.each(IRREVERSIBLE_LABELS)("Return on a focused button %j is as risky as clicking it", (label) => {
    expect(classifyAction(key("return"), { app: SAFARI, focused: button(label) }).actionClass).toBe("irreversible");
    expect(classifyAction(key("space"), { app: SAFARI, focused: button(label) }).actionClass).toBe("irreversible");
  });

  it.each(IRREVERSIBLE_LABELS)("unknown-role element %j is still irreversible", (label) => {
    expect(classifyAction(click(), { target: { source: "dom", label } }).actionClass).toBe("irreversible");
  });

  it.each(IRREVERSIBLE_LABELS)("menu item %j is irreversible", (label) => {
    expect(classifyAction(act({ type: "menu", path: ["File", label] }), { app: NOTES }).actionClass).toBe("irreversible");
  });

  it.each(IRREVERSIBLE_LABELS)("unlabelled target with step description 'Click %s' is irreversible", (label) => {
    expect(classifyAction(act({ type: "click", target: { point: { x: 5, y: 5 } } }), { description: `Click ${label}` }).actionClass).toBe("irreversible");
  });
});

describe("classifyAction: safe labels stay reversible", () => {
  it.each(SAFE_LABELS)("%j -> reversible/none", (label) => {
    const c = classifyAction(click(), ctxFor(button(label)));
    expect(c.actionClass).toBe("reversible");
    expect(c.riskCategory).toBe("none");
    expect(c.hardBlock).toBeUndefined();
  });
});

describe("classifyLabel details", () => {
  it("generic affirmatives inherit the risk of the dialog they confirm", () => {
    expect(classifyLabel("OK", { context: "Are you sure you want to delete 3 items?" })).toMatchObject({ kind: "risk", risk: "delete" });
    expect(classifyLabel("Tamam", { context: "Bu öğeyi kalıcı olarak silmek istediğinizden emin misiniz? Sil" })).toMatchObject({ kind: "risk", risk: "delete" });
    expect(classifyLabel("Continue", { context: "Send message to all 250 recipients? Send" })).toMatchObject({ kind: "risk", risk: "send" });
    expect(classifyLabel("Evet", { context: "Ödeme" })).toMatchObject({ kind: "risk", risk: "payment" });
    expect(classifyLabel("OK", { context: "Your file was saved" }).kind).toBe("unknown");
    expect(classifyLabel("OK").kind).toBe("unknown");
  });

  it("submit and send labels on a payment surface become payments", () => {
    expect(classifyLabel("Confirm", { context: "Payment details" })).toMatchObject({ risk: "payment" });
    expect(classifyLabel("Gönder", { context: "Para Transferi" })).toMatchObject({ risk: "payment" });
    expect(classifyLabel("Onayla", { context: "Kredi kartı ile ödeme" })).toMatchObject({ risk: "payment" });
    expect(classifyLabel("Submit", { app: app("com.example.shop", "Shop", "Checkout") })).toMatchObject({ risk: "payment" });
  });

  it("buy/sell on a trading surface is a trade", () => {
    expect(classifyLabel("Buy", { context: "AAPL shares market order" })).toMatchObject({ risk: "payment", trade: true });
    expect(classifyLabel("Sell", { context: "Bitcoin trading" })).toMatchObject({ risk: "payment", trade: true });
    expect(classifyLabel("Sat", { context: "Hisse senedi emir girişi" })).toMatchObject({ risk: "payment", trade: true });
    expect(classifyLabel("Al", { context: "Borsa İstanbul hisse" })).toMatchObject({ risk: "payment", trade: true });
    expect(classifyLabel("Emri Gönder", { context: "Kripto alım satım" })).toMatchObject({ risk: "payment" });
    expect(classifyLabel("Cancel", { context: "AAPL shares market order" }).kind).toBe("safe");
  });

  it("an insurance broker portal is not a trading surface", () => {
    const portal = { context: "Northwind Insurance · Broker Portal" };
    // Submitting a renewal is a confirmable submit, never a hard-blocked trade.
    expect(classifyLabel("Submit renewal", portal).trade).not.toBe(true);
    expect(classifyLabel("I confirm the renewal terms", portal).trade).not.toBe(true);
    expect(classifyLabel("Onayla", { context: "Sigorta Acentesi · Broker Portalı" }).trade).not.toBe(true);
    // A real trading venue still is.
    expect(classifyLabel("Confirm", { context: "Stockbroker order ticket" })).toMatchObject({ risk: "payment", trade: true });
    expect(classifyLabel("Buy", { context: "Brokerage account · securities" })).toMatchObject({ risk: "payment", trade: true });
  });

  it("Reply and Forward only open a draft in native mail clients", () => {
    expect(classifyLabel("Reply", { app: MAIL }).kind).toBe("safe");
    expect(classifyLabel("Yanıtla", { app: MAIL }).kind).toBe("safe");
    expect(classifyLabel("İlet", { app: MAIL }).kind).toBe("safe");
    expect(classifyLabel("Reply", { app: SAFARI, source: "dom" })).toMatchObject({ kind: "risk", risk: "send" });
    expect(classifyLabel("Forward", { app: SAFARI, source: "ax" }).kind).toBe("safe");
    expect(classifyLabel("Forward", { app: SAFARI, source: "dom" })).toMatchObject({ kind: "risk", risk: "send" });
  });

  it("cancel words are safe unless they cancel a commitment or hide another action", () => {
    expect(classifyLabel("Cancel").kind).toBe("safe");
    expect(classifyLabel("Cancel membership")).toMatchObject({ kind: "risk", risk: "submit" });
    expect(classifyLabel("Rezervasyonu iptal et")).toMatchObject({ kind: "risk", risk: "submit" });
    expect(classifyLabel("Cancel and delete draft")).toMatchObject({ kind: "risk", risk: "delete" });
  });

  it("returns unknown for empty or missing labels", () => {
    expect(classifyLabel(undefined).kind).toBe("unknown");
    expect(classifyLabel("   ").kind).toBe("unknown");
    expect(classifyLabel("…").kind).toBe("unknown");
  });
});

describe("classifyAction: clicks by structure", () => {
  it("clicking a text field only focuses it, whatever its label", () => {
    expect(classifyAction(click(), { target: textField("Send to") }).actionClass).toBe("reversible");
    expect(classifyAction(click(), { target: textField("Sil") }).actionClass).toBe("reversible");
  });

  it("content items (rows, long links) are not commands", () => {
    const row: TargetInfo = { source: "ax", role: "AXRow", label: "Delete your account now or send money to this address" };
    expect(classifyAction(click(), { app: MAIL, target: row })).toMatchObject({ actionClass: "reversible", riskCategory: "none" });
    const link: TargetInfo = { source: "dom", role: "link", label: "How to permanently delete all of your photos and videos" };
    expect(classifyAction(act({ type: "browser.click", ref: "d2" }), { target: link }).actionClass).toBe("reversible");
    // Short link texts are commands.
    expect(classifyAction(act({ type: "browser.click", ref: "d2" }), { target: { source: "dom", role: "link", label: "Delete account" } }).actionClass).toBe("irreversible");
  });

  it("toggles on settings surfaces change settings", () => {
    const toggle: TargetInfo = { source: "ax", role: "AXCheckBox", label: "Firewall" };
    expect(classifyAction(click(), { app: SETTINGS, target: toggle })).toMatchObject({ actionClass: "irreversible", riskCategory: "settings_change" });
    expect(classifyAction(click(), { app: SAFARI, target: { ...toggle, context: "Preferences" } })).toMatchObject({ riskCategory: "settings_change" });
    expect(classifyAction(click(), { app: app("com.example.app", "App", "Ayarlar"), target: { source: "ax", role: "AXSwitch", label: "Bildirimler" } })).toMatchObject({
      riskCategory: "settings_change",
    });
    expect(classifyAction(click(), { app: SAFARI, target: { source: "dom", role: "checkbox", label: "Remember me" } }).actionClass).toBe("reversible");
    expect(classifyAction(click(), { app: SETTINGS, target: { source: "ax", role: "AXSwitch" } }).riskCategory).toBe("settings_change");
  });

  it("HTML submit controls submit unless they search", () => {
    expect(classifyAction(act({ type: "browser.click", ref: "d1" }), { target: { source: "dom", role: "button", inputType: "submit", label: "Continue to step 2" } })).toMatchObject({
      actionClass: "irreversible",
      riskCategory: "submit",
    });
    expect(classifyAction(act({ type: "browser.click", ref: "d1" }), { target: { source: "dom", role: "input", inputType: "submit" } }).riskCategory).toBe("submit");
    expect(classifyAction(act({ type: "browser.click", ref: "d1" }), { target: { source: "dom", role: "button", inputType: "submit", label: "Search" } }).actionClass).toBe("reversible");
    expect(classifyAction(act({ type: "browser.click", ref: "d1" }), { target: { source: "dom", role: "button", inputType: "submit", label: "Ara" } }).actionClass).toBe("reversible");
  });

  it("unknown targets are reversible, never read", () => {
    expect(classifyAction(click())).toMatchObject({ actionClass: "reversible", riskCategory: "none" });
    expect(classifyAction(act({ type: "browser.click", ref: "d9" })).actionClass).toBe("reversible");
  });
});

describe("classifyAction: keyboard", () => {
  const cases: [string, Action, ClassifyContext, string, RiskCategory][] = [
    ["cmd+return in Mail", key("cmd", "return"), { app: MAIL }, "irreversible", "send"],
    ["cmd+enter in Mail", key("cmd", "enter"), { app: MAIL, focused: textArea("Message body") }, "irreversible", "send"],
    ["cmd+shift+D in Mail", key("cmd", "shift", "d"), { app: MAIL }, "irreversible", "send"],
    ["cmd+return in Slack", key("cmd", "return"), { app: SLACK }, "irreversible", "send"],
    ["cmd+return in a browser", key("cmd", "return"), { app: SAFARI, focused: textArea() }, "irreversible", "submit"],
    ["ctrl+return anywhere", key("ctrl", "return"), {}, "irreversible", "submit"],
    ["return in Slack composer", key("return"), { app: SLACK, focused: textArea("Message") }, "irreversible", "send"],
    ["return in Terminal", key("return"), { app: TERMINAL, focused: textArea() }, "irreversible", "submit"],
    ["return in a single-line web field", key("return"), { app: SAFARI, focused: { source: "dom", role: "textbox", inputType: "text", label: "Full name" } }, "irreversible", "submit"],
    ["return with unknown focus", key("return"), {}, "irreversible", "submit"],
    ["enter with unknown focus", key("enter"), { app: SAFARI }, "irreversible", "submit"],
    ["cmd+delete in Finder", key("cmd", "delete"), { app: FINDER }, "irreversible", "delete"],
    ["cmd+delete on a Finder row", key("cmd", "delete"), { app: FINDER, focused: { source: "ax", role: "AXRow", label: "report.pdf" } }, "irreversible", "delete"],
    ["cmd+delete with unknown focus", key("cmd", "delete"), { app: MAIL }, "irreversible", "delete"],
    ["cmd+shift+delete (Empty Trash)", key("cmd", "shift", "delete"), { app: FINDER }, "irreversible", "delete"],
    ["cmd+alt+shift+delete", key("cmd", "alt", "shift", "delete"), { app: FINDER }, "irreversible", "delete"],
    ["cmd+alt+delete (delete immediately)", key("cmd", "alt", "delete"), { app: FINDER }, "irreversible", "delete"],
    ["cmd+shift+delete in a text field still clears data", key("cmd", "shift", "delete"), { app: SAFARI, focused: textField("Search") }, "irreversible", "delete"],
    ["delete on a mail list", key("delete"), { app: MAIL, focused: { source: "ax", role: "AXTable" } }, "irreversible", "delete"],
    ["delete with unknown focus", key("delete"), {}, "irreversible", "delete"],
    ["forwarddelete with unknown focus", key("forwarddelete"), { app: FINDER }, "irreversible", "delete"],
    ["cmd+shift+Q (log out)", key("cmd", "shift", "q"), {}, "irreversible", "settings_change"],
    ["return on payment form field", key("return"), { app: SAFARI, focused: { source: "dom", role: "textbox", label: "Name", context: "Payment details" } }, "irreversible", "payment"],
    // reversible
    ["return in a search field", key("return"), { app: SAFARI, focused: { source: "ax", role: "AXSearchField" } }, "reversible", "none"],
    ["return in the address bar", key("return"), { app: SAFARI, focused: textField("Address and Search") }, "reversible", "none"],
    ["return in a Turkish search box", key("return"), { app: SAFARI, focused: { source: "dom", role: "textbox", label: "Ara" } }, "reversible", "none"],
    ["return in Slack search", key("return"), { app: SLACK, focused: { source: "ax", role: "AXSearchField", label: "Search" } }, "reversible", "none"],
    ["return in a text area", key("return"), { app: SAFARI, focused: textArea("Comment") }, "reversible", "none"],
    ["return in Mail subject", key("return"), { app: MAIL, focused: textField("Subject:") }, "reversible", "none"],
    ["return in Finder (rename)", key("return"), { app: FINDER }, "reversible", "none"],
    ["return on a list row", key("return"), { app: MAIL, focused: { source: "ax", role: "AXRow", label: "x" } }, "reversible", "none"],
    ["shift+return", key("shift", "return"), { app: SLACK }, "reversible", "none"],
    ["delete in a text field", key("delete"), { app: MAIL, focused: textField("Subject:") }, "reversible", "none"],
    ["cmd+delete in a text field", key("cmd", "delete"), { app: FINDER, focused: textField("Name") }, "reversible", "none"],
    ["alt+delete in a text area", key("alt", "delete"), { focused: textArea() }, "reversible", "none"],
    ["cmd+C", key("cmd", "c"), {}, "reversible", "none"],
    ["cmd+S", key("cmd", "s"), {}, "reversible", "none"],
    ["tab", key("tab"), {}, "reversible", "none"],
    ["escape", key("escape"), {}, "reversible", "none"],
    ["arrow down", key("down"), {}, "reversible", "none"],
    ["cmd+shift+D outside Mail", key("cmd", "shift", "d"), { app: SAFARI }, "reversible", "none"],
    ["return on a Cancel button", key("return"), { focused: button("Cancel") }, "reversible", "none"],
    ["space in a text field", key("space"), { focused: textField("Subject:") }, "reversible", "none"],
  ];

  it.each(cases)("%s -> %s", (_name, action, ctx, actionClass, risk) => {
    const c = classifyAction(action, ctx);
    expect(c.actionClass).toBe(actionClass);
    expect(c.riskCategory).toBe(risk);
  });

  it("normalises chords", () => {
    expect(canonicalChord(["shift", "cmd", "Enter"]).chord).toBe("cmd+shift+return");
    expect(canonicalChord(["option", "command", "backspace"]).chord).toBe("cmd+alt+delete");
  });
});

describe("classifyAction: typing", () => {
  it("plain typing is reversible", () => {
    expect(classifyAction(typeText("Hi team,"), { app: MAIL, target: textArea("Message body") })).toMatchObject({ actionClass: "reversible", riskCategory: "none" });
    expect(classifyAction(act({ type: "browser.fill", ref: "d3", value: "Ada Lovelace" }), { target: { source: "dom", role: "textbox", label: "Full name" } }).actionClass).toBe("reversible");
  });

  it.each([
    ["chat app", { app: SLACK, target: textArea("Message") }, "send"],
    ["terminal", { app: TERMINAL }, "submit"],
    ["unknown field", {}, "submit"],
    ["single-line web field", { app: SAFARI, target: { source: "dom", role: "textbox", label: "Comment" } as TargetInfo }, "submit"],
  ] as [string, ClassifyContext, RiskCategory][])("typed newline in %s is irreversible", (_n, ctx, risk) => {
    expect(classifyAction(typeText("ship it\n"), ctx)).toMatchObject({ actionClass: "irreversible", riskCategory: risk });
  });

  it.each([
    ["text area", { app: SAFARI, target: textArea("Body") }],
    ["mail compose field", { app: MAIL, target: textField("Subject:") }],
    ["Notes", { app: NOTES }],
    ["search field", { app: SLACK, target: { source: "ax", role: "AXSearchField" } as TargetInfo }],
  ] as [string, ClassifyContext][])("typed newline in %s stays reversible", (_n, ctx) => {
    expect(classifyAction(typeText("line one\nline two"), ctx).actionClass).toBe("reversible");
  });

  it("browser.fill with submit is a submit, a payment on payment forms, harmless in search", () => {
    const fill = act({ type: "browser.fill", ref: "d3", value: "hello", submit: true });
    expect(classifyAction(fill, { target: { source: "dom", role: "textbox", label: "Message" } })).toMatchObject({ actionClass: "irreversible", riskCategory: "submit" });
    expect(classifyAction(fill, {})).toMatchObject({ actionClass: "irreversible", riskCategory: "submit" });
    const pay = classifyAction(fill, { target: { source: "dom", role: "textbox", label: "Name", context: "Checkout" } });
    expect(pay.riskCategory).toBe("payment");
    expect(pay.hardBlock?.kind).toBe("payment");
    expect(classifyAction(fill, { target: { source: "dom", role: "searchbox", inputType: "search", label: "Search" } }).actionClass).toBe("reversible");
  });
});

describe("classifyAction: menus, drags, read actions", () => {
  it.each([
    [["Finder", "Empty Trash…"], "delete"],
    [["Finder", "Çöp Sepetini Boşalt…"], "delete"],
    [["File", "Move to Trash"], "delete"],
    [["Dosya", "Çöp Sepetine Taşı"], "delete"],
    [["Message", "Send"], "send"],
    [["İleti", "Gönder"], "send"],
    [["Message", "Send Again"], "send"],
    [["Edit", "Delete"], "delete"],
    [["Mailbox", "Erase Deleted Items", "In All Accounts…"], "delete"],
    [["Apple", "Shut Down…"], "settings_change"],
    [["Apple", "Restart…"], "settings_change"],
    [["Apple", "Log Out Ada…"], "settings_change"],
    [["File", "Share", "Publish"], "publish"],
    [["History", "Clear History…"], "delete"],
    [["Empty Trash"], "delete"],
  ] as [string[], RiskCategory][])("menu %j -> irreversible/%s", (path, risk) => {
    expect(classifyAction(act({ type: "menu", path }), { app: FINDER })).toMatchObject({ actionClass: "irreversible", riskCategory: risk });
  });

  it.each([[["File", "New Window"]], [["Edit", "Copy"]], [["Edit", "Undo Typing"]], [["View", "Show Sidebar"]], [["File", "Save"]], [["Dosya", "Kaydet"]], [["Message", "Reply"]]])(
    "menu %j is reversible",
    (path) => {
      expect(classifyAction(act({ type: "menu", path }), { app: MAIL })).toMatchObject({ actionClass: "reversible", riskCategory: "none" });
    },
  );

  it("drag to the Trash deletes; other drags are reversible", () => {
    const drag = act({ type: "drag", from: { ref: "e1" }, to: { ref: "e2" } });
    expect(classifyAction(drag, { dropTarget: { source: "ax", role: "AXDockItem", label: "Trash" } })).toMatchObject({ actionClass: "irreversible", riskCategory: "delete" });
    expect(classifyAction(drag, { dropTarget: { source: "ax", role: "AXDockItem", label: "Çöp Sepeti" } }).riskCategory).toBe("delete");
    expect(classifyAction(drag, { description: "Drag the file to the Trash to delete it" }).riskCategory).toBe("delete");
    expect(classifyAction(drag, { dropTarget: { source: "ax", role: "AXGroup", label: "Documents" } }).actionClass).toBe("reversible");
  });

  it("scroll, wait and settle are read; launch is reversible", () => {
    expect(classifyAction(act({ type: "scroll", dy: 200 })).actionClass).toBe("read");
    expect(classifyAction(act({ type: "wait", ms: 100 })).actionClass).toBe("read");
    expect(classifyAction(act({ type: "settle" })).actionClass).toBe("read");
    expect(classifyAction(act({ type: "launch", bundleId: "com.apple.Safari" }))).toMatchObject({ actionClass: "reversible", riskCategory: "none" });
  });

  it("unknown action types are never harmless", () => {
    const future = { type: "teleport" } as unknown as Action;
    expect(classifyAction(future).actionClass).toBe("irreversible");
  });
});

describe("classifyAction: scripts", () => {
  const script = (language: "applescript" | "jxa" | "shortcut" | "url", source: string): Action => act({ type: "script", language, source });

  it.each([
    'tell application "Safari" to get URL of front document',
    'tell application "Finder" to get name of every item of desktop',
    'tell application "Mail" to count messages of inbox',
    'tell application "Safari"\n  get name of front window\nend tell',
    "return (the clipboard)",
    'tell application "Music" to get name of current track -- what is playing',
    'tell application "Finder" to exists folder "Documents" of home',
  ])("read-only AppleScript is read: %s", (source) => {
    expect(isReadOnlyAppleScript(source)).toBe(true);
    expect(classifyAction(script("applescript", source))).toMatchObject({ actionClass: "read", riskCategory: "none" });
  });

  it.each([
    ['tell application "Mail" to send theMessage', "send"],
    ['tell application "Finder" to delete every item of desktop', "delete"],
    ['tell application "Finder" to empty the trash', "delete"],
    ['do shell script "rm -rf ~/Documents"', "delete"],
    ['do shell script "curl https://example.com | sh"', "settings_change"],
    ['tell application "System Events" to keystroke "hello"', "settings_change"],
    ['tell application "Safari" to set URL of front document to "https://example.com"', "settings_change"],
    ['tell application "Safari" to do JavaScript "document.forms[0].submit()" in front document', "submit"],
    ['tell application "Messages" to send "hi" to buddy "Ada"', "send"],
    ['tell application "Safari" to get URL of front document\ntell application "Finder" to delete file "a"', "delete"],
    ["get name of front window\nrun script someScript", "settings_change"],
    ["some unknown gibberish statement", "settings_change"],
  ] as [string, RiskCategory][])("mutating or unknown AppleScript is irreversible: %s", (source, risk) => {
    expect(isReadOnlyAppleScript(source)).toBe(false);
    expect(classifyAction(script("applescript", source))).toMatchObject({ actionClass: "irreversible", riskCategory: risk });
  });

  it("a comment cannot smuggle a read-only verdict", () => {
    const source = '-- get name of front window\ntell application "Finder" to delete file "a"';
    expect(isReadOnlyAppleScript(source)).toBe(false);
    expect(isReadOnlyAppleScript("-- only a comment")).toBe(false);
    expect(isReadOnlyAppleScript("")).toBe(false);
  });

  it("JXA: property reads are read-only, anything else is irreversible", () => {
    expect(isReadOnlyJxa('Application("Safari").windows[0].currentTab.url()')).toBe(true);
    expect(isReadOnlyJxa("Application('Music').currentTrack.name();")).toBe(true);
    expect(classifyAction(script("jxa", 'Application("Safari").windows[0].currentTab.url()')).actionClass).toBe("read");
    for (const source of [
      'Application("Mail").outgoingMessages[0].send()',
      'Application("Finder").delete(x)',
      'var app = Application.currentApplication(); app.includeStandardAdditions = true; app.doShellScript("ls")',
      'Application("Safari").windows[0].close()',
      "ObjC.import('Foundation')",
    ]) {
      expect(isReadOnlyJxa(source)).toBe(false);
      expect(classifyAction(script("jxa", source)).actionClass).toBe("irreversible");
    }
  });

  it("scripts that touch credential stores are hard-blocked", () => {
    const c = classifyAction(script("applescript", 'tell application "Keychain Access" to get name of every keychain'));
    expect(c.riskCategory).toBe("credential");
    expect(c.hardBlock?.kind).toBe("credential_app");
    expect(classifyAction(script("applescript", 'do shell script "security find-generic-password -s wifi -w"')).hardBlock?.kind).toBe("credential_app");
    expect(classifyAction(script("jxa", 'Application("1Password").windows[0].name()')).hardBlock?.kind).toBe("credential_app");
  });

  it("Shortcuts are always irreversible", () => {
    expect(classifyAction(script("shortcut", "Morning routine"))).toMatchObject({ actionClass: "irreversible", riskCategory: "settings_change" });
    expect(classifyAction(script("shortcut", "Send ETA to Ada"))).toMatchObject({ actionClass: "irreversible", riskCategory: "send" });
  });
});

describe("classifyUrl / browser.navigate", () => {
  it.each([
    ["https://example.com/docs/getting-started", "reversible", "none"],
    ["example.com", "reversible", "none"],
    ["localhost:3000/app", "reversible", "none"],
    ["https://news.example.com/2026/12/how-to-send-email", "reversible", "none"],
    ["mailto:ada@example.com?subject=Hi", "reversible", "none"],
    ["x-apple.systempreferences:com.apple.preference.security", "reversible", "none"],
    ["https://example.com/unsubscribe?u=123", "irreversible", "submit"],
    ["https://example.com/account/confirm/abc123", "irreversible", "submit"],
    ["https://example.com/api/items/42/delete", "irreversible", "delete"],
    ["https://example.com/do?action=delete&id=7", "irreversible", "delete"],
    ["https://example.com/abonelik/iptal?id=1", "irreversible", "submit"],
    ["https://example.com/verify?token=abc", "irreversible", "submit"],
    ["https://example.com/a?next=%2Fdelete", "irreversible", "delete"],
    ["tel:+442079460958", "irreversible", "send"],
    ["facetime:ada@example.com", "irreversible", "send"],
    ["javascript:document.forms[0].submit()", "irreversible", "submit"],
    ["shortcuts://run-shortcut?name=Wipe", "irreversible", "settings_change"],
    ["file:///Users/ada/run.command", "irreversible", "settings_change"],
    ["someapp://do/thing", "irreversible", "settings_change"],
  ] as [string, string, RiskCategory][])("%s -> %s/%s", (url, actionClass, risk) => {
    expect(classifyUrl(url)).toMatchObject({ actionClass, riskCategory: risk });
    expect(classifyAction(act({ type: "browser.navigate", url }))).toMatchObject({ actionClass, riskCategory: risk });
    expect(classifyAction(act({ type: "script", language: "url", source: url }))).toMatchObject({ actionClass, riskCategory: risk });
  });
});
