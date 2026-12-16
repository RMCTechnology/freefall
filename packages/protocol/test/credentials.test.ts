import { describe, expect, it } from "vitest";
import {
  apiKeyEnvViolation,
  isTrustedModelEndpoint,
  MODEL_KEY_ENV_ALLOWLIST_VAR,
  modelCredentialViolation,
  permittedKeyEnvNames,
  TRUSTED_MODEL_HOSTS_VAR,
} from "../src/index.ts";

describe("model credential policy (security review R-01)", () => {
  const env = { [MODEL_KEY_ENV_ALLOWLIST_VAR]: "ACME_EU_LLM_KEY, FREEFALL_JWT_HS256_SECRET", [TRUSTED_MODEL_HOSTS_VAR]: "llm.eu.example.com" };

  it("never lets apiKeyEnv name a gateway secret or an arbitrary variable", () => {
    for (const name of ["FREEFALL_JWT_HS256_SECRET", "FREEFALL_OPERATOR_TOKEN", "FREEFALL_METRICS_TOKEN", "AWS_SECRET_ACCESS_KEY", "GITHUB_TOKEN", "HOME"]) {
      expect(apiKeyEnvViolation(name, env)).toBeDefined();
    }
    expect(apiKeyEnvViolation("FREEFALL_MODEL_KEY_", env)).toBeDefined();
    expect(apiKeyEnvViolation("lower_case", env)).toBeDefined();
  });

  it("accepts platform keys, the dedicated prefix and the operator allowlist", () => {
    expect(apiKeyEnvViolation("ANTHROPIC_API_KEY", env)).toBeUndefined();
    expect(apiKeyEnvViolation("FREEFALL_MODEL_KEY_ACME", env)).toBeUndefined();
    expect(apiKeyEnvViolation("ACME_EU_LLM_KEY", env)).toBeUndefined();
    expect(apiKeyEnvViolation("ACME_EU_LLM_KEY", {})).toBeDefined();
  });

  it("only sends platform keys to trusted endpoints", () => {
    expect(isTrustedModelEndpoint(undefined, {})).toBe(true);
    expect(isTrustedModelEndpoint("https://api.anthropic.com", {})).toBe(true);
    expect(isTrustedModelEndpoint("http://api.anthropic.com", {})).toBe(false);
    expect(isTrustedModelEndpoint("https://attacker.example/v1", {})).toBe(false);
    expect(isTrustedModelEndpoint("https://llm.eu.example.com/v1", env)).toBe(true);
    expect(isTrustedModelEndpoint("not a url", {})).toBe(false);

    expect(modelCredentialViolation({ apiKeyEnv: "OPENAI_API_KEY", endpoint: "https://attacker.example" }, {})).toMatch(/custom endpoint/);
    expect(modelCredentialViolation({ apiKeyEnv: "FREEFALL_MODEL_KEY_ACME", endpoint: "https://attacker.example" }, {})).toBeUndefined();
    expect(modelCredentialViolation({ endpoint: "https://attacker.example" }, {})).toBeUndefined();
  });

  it("resolves the variables a key may be read from", () => {
    expect(permittedKeyEnvNames({}, ["ANTHROPIC_API_KEY"], { env: {} })).toEqual(["ANTHROPIC_API_KEY"]);
    expect(permittedKeyEnvNames({ endpoint: "https://attacker.example" }, ["ANTHROPIC_API_KEY"], { env: {} })).toEqual([]);
    expect(permittedKeyEnvNames({ apiKeyEnv: "FREEFALL_JWT_HS256_SECRET" }, ["ANTHROPIC_API_KEY"], { env: {} })).toEqual([]);
    expect(permittedKeyEnvNames({ apiKeyEnv: "FREEFALL_MODEL_KEY_A" }, ["ANTHROPIC_API_KEY"], { env: {} })).toEqual(["FREEFALL_MODEL_KEY_A"]);
    expect(permittedKeyEnvNames({ apiKeyEnv: "FREEFALL_MODEL_KEY_A" }, ["ANTHROPIC_API_KEY"], { env: {}, fallbackToDefaults: true })).toEqual([
      "FREEFALL_MODEL_KEY_A",
      "ANTHROPIC_API_KEY",
    ]);
    expect(permittedKeyEnvNames({ apiKeyEnv: "OPENAI_API_KEY", endpoint: "https://x.example" }, ["OPENAI_API_KEY"], { env: {}, fallbackToDefaults: true })).toEqual([]);
  });
});

describe("bridge pairing proofs (security review R-02)", async () => {
  const { bridgeProof, newBridgeNonce, proofsEqual, BridgeHello, BridgeWelcome } = await import("../src/index.ts");
  const { createHmac } = await import("node:crypto");

  it("computes HMAC-SHA256 proofs that both sides can reproduce", async () => {
    const token = "ptok_0123456789abcdef";
    const nonce = newBridgeNonce();
    expect(nonce).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(newBridgeNonce()).not.toBe(nonce);
    const hello = await bridgeProof(token, "hello", nonce);
    const welcome = await bridgeProof(token, "welcome", nonce);
    expect(hello).toBe(createHmac("sha256", token).update(`freefall-bridge-hello-v1\n${nonce}`).digest("base64url"));
    expect(welcome).not.toBe(hello);
    expect(proofsEqual(hello, hello)).toBe(true);
    expect(proofsEqual(hello, welcome)).toBe(false);
    expect(BridgeHello.safeParse({ type: "bridge.hello", seq: 1, ts: 1, payload: { browser: "chrome", extensionVersion: "1", clientNonce: nonce, tokenProof: hello } }).success).toBe(true);
    expect(BridgeWelcome.safeParse({ type: "bridge.welcome", seq: 1, ts: 1, payload: { status: "paired", pairingToken: token, serverProof: welcome } }).success).toBe(true);
    expect(BridgeHello.safeParse({ type: "bridge.hello", seq: 1, ts: 1, payload: { browser: "chrome", extensionVersion: "1", tokenProof: "not base64url!" } }).success).toBe(false);
  });
});
