import { describe, expect, it } from "vitest";
import { createDefaultRedactor, defaultRedactor, ibanValid, luhnValid, tcKimlikValid } from "../src/index.ts";

describe("default redactor", () => {
  it("masks Luhn-valid card numbers but keeps the last four", () => {
    expect(defaultRedactor("pay 4111 1111 1111 1111 now")).toBe("pay [CARD ****1111] now");
    expect(defaultRedactor("card 4111-1111-1111-1111")).toBe("card [CARD ****1111]");
  });
  it("leaves non-card digit runs alone", () => {
    expect(defaultRedactor("order 1234567890123")).toBe("order 1234567890123");
    expect(luhnValid("4111111111111111")).toBe(true);
  });
  it("masks valid IBANs", () => {
    const out = defaultRedactor("send to GB82 WEST 1234 5698 7654 32 please");
    expect(out).toBe("send to [IBAN GB82…5432] please");
    expect(ibanValid("TR330006100519786457841326")).toBe(true);
    expect(defaultRedactor("TR33 0006 1005 1978 6457 8413 26")).toContain("[IBAN TR33…1326]");
    expect(defaultRedactor("GB82 WEST 1234 5698 7654 33")).not.toContain("[IBAN");
  });
  it("partially masks e-mail addresses", () => {
    expect(defaultRedactor("mail jane.doe@example.co.uk today")).toBe("mail j***@example.co.uk today");
  });
  it("masks valid TC Kimlik numbers only", () => {
    expect(tcKimlikValid("10000000146")).toBe(true);
    expect(defaultRedactor("TC 10000000146 ok")).toBe("TC [TCKN *********46] ok");
    expect(defaultRedactor("phone 05321234567")).toBe("phone 05321234567");
  });
  it("masks NI numbers and ignores invalid prefixes", () => {
    expect(defaultRedactor("NI AB 12 34 56 C")).toBe("NI [NINO AB ** ** ** C]");
    expect(defaultRedactor("ref ab123456c")).toContain("[NINO AB");
    expect(defaultRedactor("BG123456A")).toBe("BG123456A");
  });
  it("can disable rules", () => {
    const r = createDefaultRedactor({ email: false });
    expect(r("a@b.com")).toBe("a@b.com");
  });
});
