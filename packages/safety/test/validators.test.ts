import { describe, expect, it } from "vitest";
import { cardNetwork, findSensitiveData, isCardNumber, isIban, isTcKimlik, isUkNino, isUsSsn, luhnValid } from "../src/index.ts";

describe("Luhn / card numbers", () => {
  it.each([
    ["4111111111111111", "visa"],
    ["4111 1111 1111 1111", "visa"],
    ["4012-8888-8888-1881", "visa"],
    ["5555555555554444", "mastercard"],
    ["2223003122003222", "mastercard"],
    ["378282246310005", "amex"],
    ["371449635398431", "amex"],
    ["6011111111111117", "discover"],
    ["3530111333300000", "jcb"],
    ["30569309025904", "diners"],
    ["6200000000000005", "unionpay"],
    ["9792030394440796", "troy"],
  ])("accepts %s (%s)", (number, network) => {
    expect(isCardNumber(number)).toBe(true);
    expect(cardNetwork(number.replace(/\D/g, ""))).toBe(network);
  });

  it.each([
    ["4111111111111112", "bad checksum"],
    ["5555555555554445", "bad checksum"],
    ["378282246310006", "bad checksum"],
    ["411111111111", "too short for visa"],
    ["0000000000000000", "repeated digit"],
    ["1234567812345678", "bad checksum"],
    ["4111 1111 1111 111a", "non digit"],
    ["", "empty"],
    ["1234567890123452", "luhn-valid but unknown issuer"],
  ])("rejects %s (%s)", (number) => {
    expect(isCardNumber(number)).toBe(false);
  });

  it("accepts unknown issuers when asked to", () => {
    expect(luhnValid("1234567890123452")).toBe(true);
    expect(isCardNumber("1234567890123452", { anyIssuer: true })).toBe(true);
  });

  it("luhnValid rejects non-digits and empty input", () => {
    expect(luhnValid("")).toBe(false);
    expect(luhnValid("4111x")).toBe(false);
  });
});

describe("IBAN (mod-97)", () => {
  it.each([
    "GB82 WEST 1234 5698 7654 32",
    "GB82WEST12345698765432",
    "DE89 3704 0044 0532 0130 00",
    "TR33 0006 1005 1978 6457 8413 26",
    "tr330006100519786457841326",
    "FR14 2004 1010 0505 0001 3M02 606",
    "NL91 ABNA 0417 1643 00",
    "ES91 2100 0418 4502 0005 1332",
    "IT60 X054 2811 1010 0000 0123 456",
    "CH93 0076 2011 6238 5295 7",
  ])("accepts %s", (iban) => {
    expect(isIban(iban)).toBe(true);
  });

  it.each([
    ["GB82 WEST 1234 5698 7654 33", "bad check digits"],
    ["TR33 0006 1005 1978 6457 8413 27", "bad check digits"],
    ["DE89 3704 0044 0532 0130", "wrong length for DE"],
    ["XX82 WEST 1234 5698 7654 32", "unknown country"],
    ["GB82-WEST-1234", "too short"],
    ["hello world", "not an iban"],
    ["", "empty"],
  ])("rejects %s (%s)", (iban) => {
    expect(isIban(iban)).toBe(false);
  });
});

describe("TC Kimlik No", () => {
  it.each(["10000000146", "11111111110", "12345678950"])("accepts %s", (n) => {
    expect(isTcKimlik(n)).toBe(true);
  });
  it.each([
    ["10000000147", "bad last digit"],
    ["10000000156", "bad tenth digit"],
    ["01234567890", "leading zero"],
    ["1000000014", "ten digits"],
    ["100000001466", "twelve digits"],
    ["1000000014a", "non digit"],
    ["05321234567", "phone number"],
  ])("rejects %s (%s)", (n) => {
    expect(isTcKimlik(n)).toBe(false);
  });
});

describe("UK National Insurance number", () => {
  it.each(["AB123456C", "AB 12 34 56 C", "ab123456c", "JG103759A", "PP 12 34 56 D"])("accepts %s", (n) => {
    expect(isUkNino(n)).toBe(true);
  });
  it.each([
    ["BG123456A", "disallowed prefix"],
    ["GB123456A", "disallowed prefix"],
    ["DA123456A", "D not allowed as first letter"],
    ["AO123456A", "O not allowed as second letter"],
    ["AB123456E", "suffix must be A-D"],
    ["AB12345C", "five digits"],
    ["QQ123456C", "Q not allowed"],
  ])("rejects %s (%s)", (n) => {
    expect(isUkNino(n)).toBe(false);
  });
});

describe("US SSN", () => {
  it.each(["078-05-1120", "123-45-6789", "123456789", "536 22 8726"])("accepts %s", (n) => {
    expect(isUsSsn(n)).toBe(true);
  });
  it.each([
    ["000-12-3456", "area 000"],
    ["666-12-3456", "area 666"],
    ["900-12-3456", "area 9xx"],
    ["123-00-4567", "group 00"],
    ["123-45-0000", "serial 0000"],
    ["123-45-678", "too short"],
    ["12-345-6789", "wrong grouping"],
  ])("rejects %s (%s)", (n) => {
    expect(isUsSsn(n)).toBe(false);
  });
});

describe("findSensitiveData", () => {
  it("finds each kind with correct offsets", () => {
    const text = "card 4111 1111 1111 1111, iban TR33 0006 1005 1978 6457 8413 26, tc 10000000146, ssn 078-05-1120, ni AB 12 34 56 C.";
    const found = findSensitiveData(text);
    expect(found.map((m) => m.kind)).toEqual(["card_number", "iban", "tr_tckn", "us_ssn", "uk_nino"]);
    expect(text.slice(found[0]!.start, found[0]!.end)).toBe("4111 1111 1111 1111");
    expect(text.slice(found[1]!.start, found[1]!.end)).toBe("TR33 0006 1005 1978 6457 8413 26");
    expect(text.slice(found[2]!.start, found[2]!.end)).toBe("10000000146");
    expect(text.slice(found[4]!.start, found[4]!.end)).toBe("AB 12 34 56 C");
  });

  it("finds an IBAN followed by more words", () => {
    const text = "Send to GB82 WEST 1234 5698 7654 32 today please";
    const found = findSensitiveData(text);
    expect(found).toHaveLength(1);
    expect(text.slice(found[0]!.start, found[0]!.end)).toBe("GB82 WEST 1234 5698 7654 32");
  });

  it("finds secret tokens", () => {
    for (const secret of [
      "sk-abcdefghijklmnopqrstuvwxyz123456",
      "AKIAIOSFODNN7EXAMPLE",
      "ghp_abcdefghijklmnopqrstuvwxyz0123456789",
      "xoxb-123456789012-abcdefghijkl",
      "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U",
      "-----BEGIN RSA PRIVATE KEY-----\nMIIEow\n-----END RSA PRIVATE KEY-----",
    ]) {
      expect(findSensitiveData(`value: ${secret}`).map((m) => m.kind)).toContain("secret_token");
    }
  });

  it.each([
    "Call me on 0532 123 45 67 tomorrow",
    "Order number 1234567890123452 has shipped",
    "The meeting is on 2026-12-16 at 10:00",
    "Tracking id 9400111899223197428490",
    "Invoice 000-12-3456",
    "Total 1,234,567.89 TRY",
    "Phone +44 20 7946 0958",
    "Hi team, see you at 3",
  ])("ignores ordinary text: %s", (text) => {
    expect(findSensitiveData(text)).toEqual([]);
  });
});
