import { describe, expect, it } from "vitest";
import { BUILTIN_ORIGIN_BLOCKLIST, OriginBlocklist, isWebUrl, parseOriginPattern } from "../src/shared/blocklist.ts";

describe("OriginBlocklist", () => {
  const list = new OriginBlocklist(["bank.example.com", "*.wallet.test", "https://vault.corp.test:8443", "not a host/", ""]);

  it("matches hosts with subdomains, subdomain-only wildcards and exact origins", () => {
    expect(list.isBlocked("https://bank.example.com/login")).toBe(true);
    expect(list.isBlocked("https://online.bank.example.com/")).toBe(true);
    expect(list.isBlocked("https://BANK.EXAMPLE.COM./x")).toBe(true);
    expect(list.isBlocked("https://notbank.example.com/")).toBe(false);
    expect(list.isBlocked("https://wallet.test/")).toBe(false);
    expect(list.isBlocked("https://app.wallet.test/")).toBe(true);
    expect(list.isBlocked("https://vault.corp.test:8443/a")).toBe(true);
    expect(list.isBlocked("https://vault.corp.test/a")).toBe(false);
    expect(list.isBlocked("https://example.org/")).toBe(false);
  });

  it("always includes the built-in password-manager vaults", () => {
    expect(list.patterns.slice(0, BUILTIN_ORIGIN_BLOCKLIST.length)).toEqual([...BUILTIN_ORIGIN_BLOCKLIST]);
    expect(list.isBlocked("https://vault.bitwarden.com/#/vault")).toBe(true);
    expect(list.isBlocked("https://my.1password.com/")).toBe(true);
    expect(new OriginBlocklist([], false).isBlocked("https://my.1password.com/")).toBe(false);
  });

  it("fails closed for non-web and unparsable URLs", () => {
    expect(list.isBlocked("chrome://settings")).toBe(true);
    expect(list.isBlocked("file:///etc/passwd")).toBe(true);
    expect(list.isBlocked("not a url")).toBe(true);
    expect(list.isBlocked("about:blank")).toBe(false);
    expect(isWebUrl("https://a.test")).toBe(true);
    expect(isWebUrl("javascript:alert(1)")).toBe(false);
  });

  it("parses pattern forms and ignores malformed ones", () => {
    expect(parseOriginPattern("Bank.Example.com")).toEqual({ kind: "host", host: "bank.example.com" });
    expect(parseOriginPattern("*.x.test")).toEqual({ kind: "subdomains", host: "x.test" });
    expect(parseOriginPattern("https://a.test/path")).toEqual({ kind: "origin", origin: "https://a.test" });
    expect(parseOriginPattern("ftp://a.test")).toBeUndefined();
    expect(parseOriginPattern("a b")).toBeUndefined();
    expect(parseOriginPattern("bücher.example")).toEqual({ kind: "host", host: "xn--bcher-kva.example" });
  });
});
