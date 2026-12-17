import { describe, expect, it } from "vitest";
import { filterAttributes } from "../src/attributes.ts";

/** Attribute names and values the agent runtime puts on its spans; rejected ones are dropped and logged per span. */
describe("allowlist covers the agent runtime span attributes", () => {
  it("accepts every attribute the runtime emits", () => {
    const { accepted, violations } = filterAttributes({
      decidedBy: "rules",
      degraded: false,
      speculative: true,
      batched: false,
      steps: 3,
      inputTokens: 1200,
      outputTokens: 40,
      stopReason: "tool_use",
      resolvedBy: "fallbackPoint",
      outcome: "replanned",
      code: "provider_timeout",
      retryable: true,
    });
    expect(violations).toEqual([]);
    expect(Object.keys(accepted)).toHaveLength(12);
  });

  it("still rejects free text in those keys", () => {
    const { violations } = filterAttributes({ stopReason: "the user typed a password", decidedBy: "x y" });
    expect(violations.map((v) => v.key).sort()).toEqual(["decidedBy", "stopReason"]);
  });
});
