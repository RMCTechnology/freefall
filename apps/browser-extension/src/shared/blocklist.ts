/**
 * Origin blocklist (BRD "App policy": banking, password managers). The
 * extension refuses to snapshot, act on or draw overlays in tabs whose origin
 * matches. Patterns come from the workspace policy (`bridge.config`) and are
 * merged with a small built-in list of password-manager vaults; the stricter
 * union always wins.
 *
 * Pattern forms:
 * - `bank.example.com`: that host and all its subdomains;
 * - `*.example.com`: subdomains only;
 * - `https://vault.example.com[:port]`: exactly that origin.
 */

/** Password-manager web vaults that are always blocked. */
export const BUILTIN_ORIGIN_BLOCKLIST: readonly string[] = Object.freeze([
  "vault.bitwarden.com",
  "vault.bitwarden.eu",
  "1password.com",
  "1password.eu",
  "lastpass.com",
  "dashlane.com",
  "keepersecurity.com",
  "passwords.google.com",
]);

/** URL schemes the extension may inspect and act on. */
const WEB_SCHEMES = new Set(["http:", "https:"]);

type ParsedPattern =
  | { kind: "host"; host: string }
  | { kind: "subdomains"; host: string }
  | { kind: "origin"; origin: string };

function normalizeHost(host: string): string | undefined {
  const trimmed = host.trim().toLowerCase().replace(/\.+$/, "");
  if (trimmed === "" || /[\s/?#@]/.test(trimmed)) return undefined;
  try {
    return new URL(`https://${trimmed}`).hostname;
  } catch {
    return undefined;
  }
}

/** Parses one pattern; returns `undefined` for malformed entries (which are ignored). */
export function parseOriginPattern(raw: string): ParsedPattern | undefined {
  const value = raw.trim();
  if (value === "") return undefined;
  if (value.includes("://")) {
    try {
      const url = new URL(value);
      if (!WEB_SCHEMES.has(url.protocol)) return undefined;
      return { kind: "origin", origin: url.origin };
    } catch {
      return undefined;
    }
  }
  if (value.startsWith("*.")) {
    const host = normalizeHost(value.slice(2));
    return host === undefined ? undefined : { kind: "subdomains", host };
  }
  const host = normalizeHost(value);
  return host === undefined ? undefined : { kind: "host", host };
}

/** True when the URL is an ordinary web page the extension may inspect (http/https). */
export function isWebUrl(url: string): boolean {
  try {
    return WEB_SCHEMES.has(new URL(url).protocol);
  } catch {
    return false;
  }
}

/** Matches URLs against a set of origin patterns. */
export class OriginBlocklist {
  readonly #patterns: ParsedPattern[];
  readonly #raw: string[];

  /**
   * @param patterns policy patterns; malformed entries are ignored.
   * @param includeBuiltins merge {@link BUILTIN_ORIGIN_BLOCKLIST} (default true).
   */
  constructor(patterns: readonly string[] = [], includeBuiltins = true) {
    const all = includeBuiltins ? [...BUILTIN_ORIGIN_BLOCKLIST, ...patterns] : [...patterns];
    this.#raw = [...new Set(all.map((p) => p.trim()).filter((p) => p !== ""))];
    this.#patterns = this.#raw.map(parseOriginPattern).filter((p): p is ParsedPattern => p !== undefined);
  }

  /** The effective pattern list (built-ins first). */
  get patterns(): readonly string[] {
    return this.#raw;
  }

  /**
   * True when the URL must not be touched. Fails closed: unparsable URLs are
   * blocked. Non-web URLs (chrome://, about:, file:) are reported as blocked
   * too, since content scripts must not run there.
   */
  isBlocked(url: string): boolean {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return true;
    }
    if (parsed.protocol === "about:" && (parsed.href === "about:blank" || parsed.href === "about:srcdoc")) return false;
    if (!WEB_SCHEMES.has(parsed.protocol)) return true;
    const host = parsed.hostname.toLowerCase().replace(/\.+$/, "");
    return this.#patterns.some((p) => {
      switch (p.kind) {
        case "origin":
          return parsed.origin === p.origin;
        case "host":
          return host === p.host || host.endsWith(`.${p.host}`);
        case "subdomains":
          return host.endsWith(`.${p.host}`);
      }
    });
  }
}
