import { describe, expect, it } from "vitest";
import { detectLanguage, LanguageTracker, resolveLang, tokenize } from "../src/lang/detector.ts";

const EN = [
  "reply to Ayşe and say I'll call tomorrow",
  "open the downloads folder",
  "send this email to Mehmet",
  "wait, add Mehmet in cc",
  "click the blue button at the top",
  "can you find the invoice from last week",
  "stop",
  "yes, delete it",
  "scroll down a bit please",
  "what's on my calendar today",
  "close all the windows except Safari",
  "type hello world and press enter",
  "export this document as a PDF",
  "go back to the previous page",
  "search for flights to Istanbul",
  "thanks, that's all",
  "move the file into the reports folder",
  "show me the latest messages from Gülşen",
];

const TR = [
  "Ayşe'ye cevap ver ve yarın arayacağımı söyle",
  "indirilenler klasörünü aç",
  "bu e-postayı Mehmet'e gönder",
  "dur, Mehmet'i bilgi olarak ekle",
  "üstteki mavi düğmeye tıkla",
  "geçen haftanın faturasını bulabilir misin",
  "dur",
  "evet, sil",
  "biraz aşağı kaydır lütfen",
  "bugün takvimimde ne var",
  "Safari hariç bütün pencereleri kapat",
  "merhaba dünya yaz ve enter'a bas",
  "bu belgeyi PDF olarak dışa aktar",
  "önceki sayfaya geri dön",
  "İstanbul'a uçak bileti ara",
  "teşekkürler, bu kadar",
  "dosyayı raporlar klasörüne taşı",
  "lutfen maili simdi gonder",
  "tamam",
  "iptal et",
];

describe("detectLanguage", () => {
  it.each(EN)("classifies English: %s", (text) => {
    expect(detectLanguage(text).lang).toBe("en");
  });

  it.each(TR)("classifies Turkish: %s", (text) => {
    expect(detectLanguage(text).lang).toBe("tr");
  });

  it("returns no guess for ambiguous or empty text", () => {
    expect(detectLanguage("").lang).toBeUndefined();
    expect(detectLanguage("ok").lang).toBeUndefined();
    expect(detectLanguage("PDF 42").lang).toBeUndefined();
  });

  it("handles Turkish dotted/dotless I casing", () => {
    expect(tokenize("İSTANBUL'A GİT")).toEqual(["istanbul'a", "git"]);
    expect(detectLanguage("IŞIKLARI KAPAT").lang).toBe("tr");
  });

  it("reports confidence", () => {
    const strong = detectLanguage("bunu hemen şimdi gönder lütfen");
    const weak = detectLanguage("Gülşen");
    expect(strong.confidence).toBeGreaterThan(weak.confidence);
  });
});

describe("LanguageTracker", () => {
  it("switches language mid-session on clear evidence", () => {
    const t = new LanguageTracker();
    expect(t.current).toBe("en");
    expect(t.commit("open the mail app").lang).toBe("en");
    const c = t.commit("şimdi yeni bir mesaj yaz");
    expect(c).toEqual({ lang: "tr", changed: true, previous: "en" });
    expect(t.current).toBe("tr");
    expect(t.commit("send it now please")).toMatchObject({ lang: "en", changed: true });
  });

  it("keeps the current language for ambiguous utterances (hysteresis)", () => {
    const t = new LanguageTracker({ initial: "tr" });
    expect(t.commit("ok").lang).toBe("tr");
    expect(t.commit("PDF").lang).toBe("tr");
    expect(t.estimate("Gmail")).toBe("tr");
  });

  it("combines STT tags with text evidence", () => {
    const t = new LanguageTracker();
    // Tag alone (no text evidence) wins over stickiness.
    expect(t.estimate("Zoom", "tr")).toBe("tr");
    // Strong text evidence outweighs a wrong tag.
    expect(t.estimate("please open the settings window and close it", "tr")).toBe("en");
  });

  it("forces the language when the locale is fixed", () => {
    const t = new LanguageTracker({ locale: "tr" });
    expect(t.current).toBe("tr");
    expect(t.commit("open the file").lang).toBe("tr");
    expect(t.setLocale("en")).toEqual({ lang: "en", changed: true, previous: "tr" });
    t.setLocale("auto");
    expect(t.commit("dosyayı aç").lang).toBe("tr");
  });

  it("resolveLang prefers tag, then locale, then detection", () => {
    expect(resolveLang("dosyayı aç", "auto", "en")).toBe("en");
    expect(resolveLang("open", "tr")).toBe("tr");
    expect(resolveLang("dosyayı aç", "auto")).toBe("tr");
    expect(resolveLang("", "auto", undefined, "tr")).toBe("tr");
  });
});
