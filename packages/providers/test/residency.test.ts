import { describe, expect, it } from "vitest";
import type { ModelRef } from "@freefall/protocol";
import { fixtureWorkspace } from "@freefall/protocol/fixtures";
import { checkResidency, defaultRequiresResidency, ResidencyPolicy, ResidencyViolationError, validateModelConfig } from "../src/index.ts";

const ref = (r: Partial<ModelRef> & Pick<ModelRef, "provider">): ModelRef => ({ model: "m", hosting: "cloud", ...r });

describe("data residency", () => {
  it("requires residency for UK/EU business and enterprise workspaces by default", () => {
    expect(defaultRequiresResidency({ region: "uk", plan: "business" })).toBe(true);
    expect(defaultRequiresResidency({ region: "eu", plan: "enterprise" })).toBe(true);
    expect(defaultRequiresResidency({ region: "uk", plan: "pro" })).toBe(false);
    expect(defaultRequiresResidency({ region: "us", plan: "enterprise" })).toBe(false);
    expect(defaultRequiresResidency({ region: "tr", plan: "business" })).toBe(false);
  });

  it("rejects global vendor endpoints even when they claim an EU region", () => {
    for (const r of [
      ref({ provider: "anthropic" }),
      ref({ provider: "openai", region: "eu" }),
      ref({ provider: "google", region: "eu" }),
      ref({ provider: "openai-compatible", hosting: "eu_hosted", region: "eu", endpoint: "https://api.openai.com/v1" }),
      ref({ provider: "openai-compatible", hosting: "on_prem", endpoint: "https://api.anthropic.com" }),
    ]) {
      expect(checkResidency(r, "eu").ok).toBe(false);
      expect(checkResidency(r, "uk").ok).toBe(false);
    }
  });

  it("accepts in-region endpoints, on-prem, on-device and in-process mocks", () => {
    const euHosted = ref({ provider: "openai-compatible", hosting: "eu_hosted", region: "eu", endpoint: "https://llm.eu.example.com/v1" });
    expect(checkResidency(euHosted, "eu").ok).toBe(true);
    expect(checkResidency(euHosted, "uk").ok).toBe(true); // UK allows EEA processing
    expect(checkResidency(ref({ provider: "openai-compatible", hosting: "eu_hosted", region: "uk", endpoint: "https://llm.uk.example.com/v1" }), "eu").ok).toBe(false);
    expect(checkResidency(ref({ provider: "mistral", hosting: "eu_hosted" }), "eu").ok).toBe(true); // default endpoint is in the EU
    expect(checkResidency(ref({ provider: "vllm", hosting: "on_prem", endpoint: "http://10.0.0.5:8000/v1" }), "uk").ok).toBe(true);
    expect(checkResidency(ref({ provider: "vllm", hosting: "on_prem", endpoint: "http://10.0.0.5:8000/v1", region: "us" }), "uk").ok).toBe(false);
    expect(checkResidency(ref({ provider: "apple-fm", hosting: "on_device" }), "eu").ok).toBe(true);
    expect(checkResidency(ref({ provider: "mock" }), "eu").ok).toBe(true);
    const vertexEu = ref({
      provider: "google",
      region: "eu",
      endpoint: "https://europe-west4-aiplatform.googleapis.com/v1/projects/p/locations/europe-west4/publishers/google",
    });
    expect(checkResidency(vertexEu, "eu").ok).toBe(true);
  });

  it("rejects cloud endpoints that do not declare a region", () => {
    const r = checkResidency(ref({ provider: "openai-compatible", endpoint: "https://llm.example.com/v1" }), "eu");
    expect(r).toEqual({ ok: false, reason: expect.stringContaining("does not declare a processing region") });
  });

  it("only enforces when the workspace requires it, and asserts with a typed error", () => {
    const policy = new ResidencyPolicy();
    const anthropic = ref({ provider: "anthropic" });
    expect(policy.check(anthropic, { region: "uk", plan: "personal" }).ok).toBe(true);
    expect(() => policy.assert(anthropic, { region: "uk", plan: "business" })).toThrow(ResidencyViolationError);
    const always = new ResidencyPolicy({ requires: () => true, allowedModelRegions: { tr: ["tr", "eu"] } });
    expect(always.check(ref({ provider: "x", region: "eu", endpoint: "https://llm.example.eu/v1" }), { region: "tr", plan: "pro" }).ok).toBe(true);
  });

  it("validates a workspace model configuration", () => {
    const workspace = fixtureWorkspace();
    expect(validateModelConfig(workspace)).toEqual([]);
    workspace.modelConfig.vision = ref({ provider: "anthropic" });
    const violations = validateModelConfig(workspace);
    expect(violations).toHaveLength(1);
    expect(violations[0]).toMatchObject({ kind: "vision" });
  });
});
