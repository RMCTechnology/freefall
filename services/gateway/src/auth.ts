/**
 * Bearer-token authentication (NFR-09).
 *
 * Accepts JWTs signed with HS256 (shared secret) or RS256 (public key), and,
 * in development only, `dev.` tokens. Verification uses `node:crypto` with
 * constant-time comparison; no token is ever logged.
 *
 * JWT claim mapping to {@link AuthClaims}:
 * - `sub` -> `userId`
 * - `wid` (or `workspaceId`, `workspace_id`) -> `workspaceId`
 * - `role` -> `role` (`owner` | `admin` | `member`; default `member`)
 * - `email` -> `email` (dropped when `email_verified` is false)
 * - `exp` (seconds) -> `expiresAt` (ms); required
 * - `nbf`, `iss`, `aud` are checked when present / configured.
 */
import { createHmac, createPublicKey, createVerify, timingSafeEqual, type KeyObject } from "node:crypto";
import { AuthClaims, SeatRole } from "@freefall/protocol";

/** Why a token was rejected (content-free). */
export type AuthFailure = "malformed" | "unsupported_alg" | "bad_signature" | "expired" | "not_yet_valid" | "bad_issuer" | "bad_audience" | "bad_claims" | "disabled";

/** Thrown by {@link Authenticator.verify}. */
export class AuthError extends Error {
  override readonly name = "AuthError";
  constructor(readonly reason: AuthFailure) {
    super(`token rejected: ${reason}`);
  }
}

/** Options for {@link Authenticator}. */
export interface AuthenticatorOptions {
  hs256Secret?: string;
  /** PEM-encoded RSA public key. */
  rs256PublicKey?: string;
  issuer?: string;
  audience?: string;
  /** Accept `dev.` tokens. Never enable in production. */
  devAuth?: boolean;
  /** Workspace for dev tokens that do not name one and have no context workspace. */
  devWorkspaceId?: string;
  /** Lifetime given to dev tokens. Default 12 h. */
  devTokenTtlMs?: number;
  /** Allowed clock skew. Default 30 s. */
  clockSkewMs?: number;
  now?: () => number;
}

/** Context that can fill gaps in a dev token (the workspace a client asked for). */
export interface AuthContext {
  workspaceId?: string;
}

function base64UrlDecode(part: string): Buffer {
  if (!/^[A-Za-z0-9_-]*$/.test(part)) throw new AuthError("malformed");
  return Buffer.from(part, "base64url");
}

function parseJson(buffer: Buffer): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(buffer.toString("utf8"));
    if (value === null || typeof value !== "object" || Array.isArray(value)) throw new AuthError("malformed");
    return value as Record<string, unknown>;
  } catch (error) {
    if (error instanceof AuthError) throw error;
    throw new AuthError("malformed");
  }
}

/** Verifies bearer tokens and derives {@link AuthClaims}. */
export class Authenticator {
  readonly #options: AuthenticatorOptions;
  readonly #publicKey: KeyObject | undefined;
  readonly #now: () => number;

  constructor(options: AuthenticatorOptions) {
    this.#options = options;
    this.#now = options.now ?? Date.now;
    this.#publicKey = options.rs256PublicKey !== undefined ? createPublicKey(options.rs256PublicKey) : undefined;
  }

  /** Whether dev tokens are accepted. */
  get devAuth(): boolean {
    return this.#options.devAuth === true;
  }

  /** Verify a token and return its claims. Throws {@link AuthError}. */
  verify(token: string, context: AuthContext = {}): AuthClaims {
    if (token.startsWith("dev.")) return this.#verifyDev(token, context);
    const parts = token.split(".");
    if (parts.length !== 3) throw new AuthError("malformed");
    const [h, p, s] = parts as [string, string, string];
    const header = parseJson(base64UrlDecode(h));
    const signature = base64UrlDecode(s);
    const signingInput = `${h}.${p}`;
    switch (header["alg"]) {
      case "HS256": {
        const secret = this.#options.hs256Secret;
        if (secret === undefined) throw new AuthError("unsupported_alg");
        const expected = createHmac("sha256", secret).update(signingInput).digest();
        if (expected.length !== signature.length || !timingSafeEqual(expected, signature)) throw new AuthError("bad_signature");
        break;
      }
      case "RS256": {
        if (this.#publicKey === undefined) throw new AuthError("unsupported_alg");
        const ok = createVerify("RSA-SHA256").update(signingInput).verify(this.#publicKey, signature);
        if (!ok) throw new AuthError("bad_signature");
        break;
      }
      default:
        // Includes `none`: unsigned tokens are never accepted.
        throw new AuthError("unsupported_alg");
    }
    return this.#claims(parseJson(base64UrlDecode(p)));
  }

  #claims(payload: Record<string, unknown>): AuthClaims {
    const now = this.#now();
    const skew = this.#options.clockSkewMs ?? 30_000;
    const exp = payload["exp"];
    if (typeof exp !== "number") throw new AuthError("bad_claims");
    if (exp * 1000 + skew <= now) throw new AuthError("expired");
    const nbf = payload["nbf"];
    if (typeof nbf === "number" && nbf * 1000 - skew > now) throw new AuthError("not_yet_valid");
    if (this.#options.issuer !== undefined && payload["iss"] !== this.#options.issuer) throw new AuthError("bad_issuer");
    if (this.#options.audience !== undefined) {
      const aud = payload["aud"];
      const list = Array.isArray(aud) ? aud : [aud];
      if (!list.includes(this.#options.audience)) throw new AuthError("bad_audience");
    }
    const parsed = AuthClaims.safeParse({
      userId: payload["sub"],
      workspaceId: payload["wid"] ?? payload["workspaceId"] ?? payload["workspace_id"],
      role: payload["role"] ?? "member",
      // An email the identity provider says is unverified is ignored: it must never claim an invited seat.
      ...(typeof payload["email"] === "string" && payload["email_verified"] !== false && payload["email_verified"] !== "false" ? { email: payload["email"] } : {}),
      expiresAt: Math.round(exp * 1000),
    });
    if (!parsed.success) throw new AuthError("bad_claims");
    return parsed.data;
  }

  /** `dev.<userId>[:<workspaceId>[:<role>]]`, development only. */
  #verifyDev(token: string, context: AuthContext): AuthClaims {
    if (!this.devAuth) throw new AuthError("disabled");
    const [userId, workspaceId, role] = token.slice(4).split(":");
    const parsedRole = SeatRole.safeParse(role ?? "owner");
    const parsed = AuthClaims.safeParse({
      userId,
      workspaceId: workspaceId || context.workspaceId || this.#options.devWorkspaceId,
      role: parsedRole.success ? parsedRole.data : undefined,
      expiresAt: this.#now() + (this.#options.devTokenTtlMs ?? 12 * 3_600_000),
    });
    if (!parsed.success) throw new AuthError("bad_claims");
    return parsed.data;
  }
}

/** Claims accepted by {@link signJwt}. */
export interface JwtPayload {
  sub: string;
  wid: string;
  role?: string;
  email?: string;
  /** Seconds since epoch. */
  exp: number;
  nbf?: number;
  iss?: string;
  aud?: string | string[];
  [extra: string]: unknown;
}

/**
 * Sign an HS256 JWT. For tests, local tooling and service-to-service use; the
 * production identity provider issues user tokens.
 */
export function signJwt(payload: JwtPayload, secret: string): string {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signature = createHmac("sha256", secret).update(`${header}.${body}`).digest("base64url");
  return `${header}.${body}.${signature}`;
}

/** Extract the token from an `Authorization: Bearer <token>` header. */
export function bearerToken(header: string | undefined): string | undefined {
  if (header === undefined) return undefined;
  const match = /^Bearer\s+(\S+)\s*$/i.exec(header);
  return match?.[1];
}

/** Constant-time comparison of two secrets (for operator / metrics tokens). */
export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}
