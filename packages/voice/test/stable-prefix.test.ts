import { describe, expect, it } from "vitest";
import { StablePrefixTracker } from "../src/turn/stable-prefix.ts";

describe("StablePrefixTracker", () => {
  it("stabilises words that agree across hypotheses, never the growing tail", () => {
    const t = new StablePrefixTracker({ minAgreement: 2, stableAfterMs: 10_000 });
    expect(t.update("reply", 0).text).toBe("");
    expect(t.update("reply to", 100).text).toBe("reply");
    expect(t.update("reply to Ay", 200).text).toBe("reply to");
    const p = t.update("reply to Ayşe and", 300);
    expect(p.text).toBe("reply to");
    expect(p.words).toBe(2);
    expect(t.update("reply to Ayşe and say", 400).text).toBe("reply to Ayşe and");
  });

  it("ignores case and punctuation changes when comparing words", () => {
    const t = new StablePrefixTracker({ stableAfterMs: 10_000 });
    t.update("open the", 0);
    t.update("Open the file", 100);
    expect(t.update("Open, the file.", 200).text).toBe("Open, the");
  });

  it("stabilises the last word after it has been unchanged long enough", () => {
    const t = new StablePrefixTracker({ minAgreement: 2, stableAfterMs: 300 });
    t.update("send it", 0);
    expect(t.update("send it", 100).text).toBe("send");
    expect(t.update("send it", 350).text).toBe("send it");
  });

  it("flags revisions when the recogniser changes its mind", () => {
    const t = new StablePrefixTracker({ stableAfterMs: 10_000 });
    t.update("call Mark", 0);
    t.update("call Mark now", 100);
    expect(t.update("call Mark now please", 200)).toMatchObject({ text: "call Mark now", revised: false });
    const r = t.update("call Mike now please", 300);
    expect(r.text).toBe("call");
    expect(r.revised).toBe(true);
    t.reset();
    expect(t.update("yeni", 400)).toEqual({ text: "", words: 0, revised: false });
  });
});
