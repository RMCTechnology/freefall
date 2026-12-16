import { describe, expect, it } from "vitest";
import { containsSecrets, isSensitiveKey, redact, redactDeep, redactText } from "../src/index.ts";

describe("redactText", () => {
  it.each([
    ["my card is 4111 1111 1111 1111 ok", "my card is [REDACTED:card_number] ok"],
    ["card 1234567890123452", "card [REDACTED:card_number]"],
    ["IBAN TR33 0006 1005 1978 6457 8413 26.", "IBAN [REDACTED:iban]."],
    ["TC kimlik numaram 10000000146", "TC kimlik numaram [REDACTED:tr_tckn]"],
    ["SSN 078-05-1120", "SSN [REDACTED:us_ssn]"],
    ["NI number AB123456C", "NI number [REDACTED:uk_nino]"],
    ["key sk-abcdefghijklmnopqrstuvwxyz123456 leaked", "key [REDACTED:secret_token] leaked"],
    ["my password is hunter2", "my password is [REDACTED:password]"],
    ["password: hunter2", "password: [REDACTED:password]"],
    ["Password = \"correct horse battery\"", "Password = [REDACTED:password]"],
    ["şifre: Gizli123", "şifre: [REDACTED:password]"],
    ["ŞİFRE = Gizli123", "ŞİFRE = [REDACTED:password]"],
    ["şifrem Gizli123", "şifrem [REDACTED:password]"],
    ["parolam abc12345", "parolam [REDACTED:password]"],
    ["api_key=abcd1234efgh", "api_key=[REDACTED:password]"],
    ["PIN: 4821", "PIN: [REDACTED:password]"],
    ["Authorization: Bearer abcdefghijklmnop123456", "Authorization: Bearer [REDACTED:bearer_token]"],
    ["postgres://admin:s3cr3t@db.internal:5432/app", "postgres://admin:[REDACTED:url_credential]@db.internal:5432/app"],
    ["https://example.com/cb?code=abc123&state=x", "https://example.com/cb?code=[REDACTED:url_credential]&state=x"],
    ["https://example.com/x?access_token=tok_123456", "https://example.com/x?access_token=[REDACTED:url_credential]"],
  ])("%j", (input, expected) => {
    expect(redact(input)).toBe(expected);
    expect(containsSecrets(input)).toBe(true);
  });

  it.each([
    "Open the Mail app and reply to Ada",
    "The password is required to continue",
    "Enter your password then click Sign in",
    "Şifre alanı boş bırakılamaz",
    "Şifrem yanlış diyor",
    "Meet at 10:00, room 4111",
    "Call 0532 123 45 67",
    "The token economy is interesting",
    "",
  ])("leaves ordinary text alone: %j", (input) => {
    expect(redact(input)).toBe(input);
    expect(containsSecrets(input)).toBe(false);
  });

  it("reports redactions with offsets into the input", () => {
    const input = "a 4111 1111 1111 1111 b password: hunter2";
    const { redactions } = redactText(input);
    expect(redactions.map((r) => r.kind)).toEqual(["card_number", "password"]);
    expect(input.slice(redactions[0]!.start, redactions[0]!.end)).toBe("4111 1111 1111 1111");
    expect(input.slice(redactions[1]!.start, redactions[1]!.end)).toBe("hunter2");
  });

  it("redacts every secret in a text and merges overlaps", () => {
    const out = redact("token: sk-abcdefghijklmnopqrstuvwxyz123456 and 5555 5555 5555 4444 and TR33 0006 1005 1978 6457 8413 26");
    expect(out).not.toContain("sk-abc");
    expect(out).not.toContain("5555");
    expect(out).not.toContain("0006");
  });

  it("supports e-mail masking and custom masks", () => {
    expect(redact("write to ada@example.com", { emails: true })).toBe("write to [REDACTED:email]");
    expect(redact("write to ada@example.com")).toBe("write to ada@example.com");
    expect(redact("password: hunter2", { mask: () => "***" })).toBe("password: ***");
  });
});

describe("redactDeep", () => {
  it("redacts strings, sensitive keys and binary data without touching the input", () => {
    const input = {
      userRequest: "my password is hunter2",
      headers: { Authorization: "Bearer abcdefghijklmnop123456", "x-api-key": "k1", accept: "json" },
      authToken: "dev.test-token",
      nested: [{ sifre: "Gizli", note: "card 4111111111111111" }],
      frame: new Uint8Array(2048),
      count: 3,
      ok: true,
      nothing: null,
    };
    const out = redactDeep(input) as unknown as Record<string, any>;
    expect(out.userRequest).toBe("my password is [REDACTED:password]");
    expect(out.headers.Authorization).toBe("[REDACTED:password]");
    expect(out.headers["x-api-key"]).toBe("[REDACTED:password]");
    expect(out.headers.accept).toBe("json");
    expect(out.authToken).toBe("[REDACTED:password]");
    expect(out.nested[0].sifre).toBe("[REDACTED:password]");
    expect(out.nested[0].note).toBe("card [REDACTED:card_number]");
    expect(out.frame).toBe("[BINARY:2048 bytes]");
    expect(out.count).toBe(3);
    expect(out.ok).toBe(true);
    expect(out.nothing).toBeNull();
    expect(input.userRequest).toBe("my password is hunter2");
    expect(JSON.stringify(out)).not.toContain("hunter2");
  });

  it("cuts cycles and deep nesting, and handles errors", () => {
    const a: Record<string, unknown> = { name: "a" };
    a.self = a;
    expect((redactDeep(a) as Record<string, unknown>).self).toBe("[CIRCULAR]");
    let deep: Record<string, unknown> = { leaf: "x" };
    for (let i = 0; i < 20; i++) deep = { child: deep };
    expect(JSON.stringify(redactDeep(deep))).toContain("[TRUNCATED]");
    expect(redactDeep(new Error("bad password: hunter2"))).toEqual({ name: "Error", message: "bad password: [REDACTED:password]" });
  });

  it("isSensitiveKey", () => {
    for (const k of ["password", "Password", "authToken", "api_key", "x-api-key", "Authorization", "cookie", "client_secret", "sifre", "cardNumber", "user.password"]) {
      expect(isSensitiveKey(k)).toBe(true);
    }
    for (const k of ["name", "sessionId2x", "userRequest", "description", "keys", "count", "author"]) expect(isSensitiveKey(k)).toBe(false);
  });
});
