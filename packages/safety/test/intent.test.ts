import { describe, expect, it } from "vitest";
import type { RiskCategory } from "@freefall/protocol";
import { assessIntent } from "../src/index.ts";

describe("assessIntent", () => {
  it.each([
    ["Send the email to Bob", "send"],
    ["email Ada the Q3 report", "send"],
    ["reply to Sam saying I'll be late", "send"],
    ["Ali'ye e-postayı gönder", "send"],
    ["Ayşe'ye yanıt ver, geç kalacağımı söyle", "send"],
    ["mesajı yolla", "send"],
    ["don't forget to send it", "send"],
    ["delete the old screenshots", "delete"],
    ["get rid of these files", "delete"],
    ["empty the trash", "delete"],
    ["bu dosyaları sil", "delete"],
    ["çöp sepetini boşalt", "delete"],
    ["eski ekran görüntülerini kaldır", "delete"],
    ["buy the blue one", "purchase"],
    ["order two more of these", "purchase"],
    ["bunu satın al", "purchase"],
    ["iki tane daha sipariş ver", "purchase"],
    ["post this to LinkedIn", "publish"],
    ["publish the draft", "publish"],
    ["bunu yayınla", "publish"],
    ["Twitter'da paylaş", "publish"],
    ["submit the form", "submit"],
    ["sign me up for the newsletter", "submit"],
    ["formu gönder", "submit"],
    ["başvuruyu tamamla", "submit"],
    ["run the tests", "submit"],
    ["turn on dark mode", "settings_change"],
    ["change my default browser to Safari", "settings_change"],
    ["karanlık modu aç", "settings_change"],
    ["sesi kapat", "settings_change"],
  ] as [string, RiskCategory][])("%j matches %s", (request, risk) => {
    expect(assessIntent(request, risk)).toBe("matches");
  });

  it.each([
    ["don't send it yet", "send"],
    ["Draft a reply but do not send it", "send"],
    ["write the email, never send without asking me", "send"],
    ["prepare it without sending", "send"],
    ["hold off on sending for now", "send"],
    ["gönderme", "send"],
    ["taslağı hazırla ama gönderme", "send"],
    ["sakın gönderme", "send"],
    ["göndermeyin lütfen", "send"],
    ["send the first one but don't send the second", "send"],
    ["don't delete anything", "delete"],
    ["never remove those", "delete"],
    ["sakın silme", "delete"],
    ["silmeyin lütfen", "delete"],
    ["hiçbir şeyi silme", "delete"],
    ["don't buy it, just add it to the cart", "purchase"],
    ["satın alma, sadece sepete ekle", "purchase"],
    ["do not post it", "publish"],
    ["yayınlama", "publish"],
    ["paylaşma", "publish"],
    ["don't submit yet", "submit"],
    ["onaylama", "submit"],
    ["kabul etme", "submit"],
  ] as [string, RiskCategory][])("%j contradicts %s", (request, risk) => {
    expect(assessIntent(request, risk)).toBe("contradicts");
  });

  it.each([
    ["open Safari", "send"],
    ["what's on my calendar today", "delete"],
    ["summarise this page", "purchase"],
    ["bu sayfayı özetle", "publish"],
    ["Safari'yi aç", "delete"],
    ["", "send"],
    ["   ", "delete"],
    ["don't send it yet. OK, now send it", "send"],
  ] as [string, RiskCategory][])("%j is unclear for %s", (request, risk) => {
    expect(assessIntent(request, risk)).toBe("unclear");
  });

  it("reads negation within one sentence or instruction, not across them", () => {
    // A correction ("instead of 10") followed by an answer ("Her email is ...") is not "don't send".
    expect(assessIntent("Set up a call with Priya on Friday at 10 and invite her\nActually make it 11 instead of 10\nHer email is priya@brokerdesk.example", "send")).not.toBe("contradicts");
    expect(assessIntent("Use 11 instead of 10. Email Bob the notes", "send")).toBe("matches");
    // A real "don't" in its own sentence or instruction still wins.
    expect(assessIntent("Draft a reply to Sam. Don't send it yet.", "send")).toBe("contradicts");
    expect(assessIntent("Write the email to Bob\nactually do not send it", "send")).toBe("contradicts");
    expect(assessIntent("Write to sam@example.com. Do not send it.", "send")).toBe("contradicts");
  });

  it("Turkish noun forms are not negations", () => {
    expect(assessIntent("silme işlemini onayla", "delete")).not.toBe("contradicts");
    expect(assessIntent("gönderme tuşuna bas", "send")).not.toBe("contradicts");
  });

  it("has no vocabulary for none, credential and payment", () => {
    expect(assessIntent("pay the invoice", "payment")).toBe("not_applicable");
    expect(assessIntent("type my password", "credential")).toBe("not_applicable");
    expect(assessIntent("click it", "none")).toBe("not_applicable");
  });
});
