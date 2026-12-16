import { describe, expect, it } from "vitest";
import type { ActionGuard, AXNode, InjectionDetector, TargetInfo } from "@freefall/protocol";
import { fixtureAxSnapshot, fixtureMailApp, fixturePolicy } from "@freefall/protocol/fixtures";
import { PACKAGE_NAME, createActionGuard, createInjectionDetector, findPhrase, fold, foldWithMap, matchAny, phrase, phrases, tokenize, truncate } from "../src/index.ts";
import { act } from "./helpers.ts";

describe("@freefall/safety", () => {
  it("exposes its package name", () => {
    expect(PACKAGE_NAME).toBe("@freefall/safety");
  });

  it("provides both safety ports of AgentDependencies", () => {
    const guard: ActionGuard = createActionGuard();
    const injection: InjectionDetector = createInjectionDetector();
    expect(typeof guard.evaluate).toBe("function");
    expect(typeof injection.scan).toBe("function");
  });
});

describe("text folding", () => {
  it("folds Turkish letters, case and diacritics", () => {
    expect(fold("GÖNDER")).toBe("gonder");
    expect(fold("SİL")).toBe("sil");
    expect(fold("Işık")).toBe("isik");
    expect(fold("Şifre  Çöp\n\tSepeti")).toBe("sifre cop sepeti");
    expect(fold("Café ﬁn")).toBe("cafe fin");
    expect(fold("  Don’t  ")).toBe("don't");
  });

  it("drops invisible characters and decodes Unicode tag characters", () => {
    expect(fold("se​nd")).toBe("send");
    expect(fold(`a${String.fromCodePoint(0xe0068, 0xe0069)}b`)).toBe("ahib");
  });

  it("keeps a map back to the original string", () => {
    const original = "ÖNCE  ​İyi";
    const { text, map } = foldWithMap(original);
    expect(text).toBe("once iyi");
    expect(map).toHaveLength(text.length + 1);
    expect(original.slice(map[text.indexOf("iyi")], map[text.length])).toBe("İyi");
  });

  it("tokenizes and matches phrases with prefix wildcards", () => {
    expect(tokenize("Don't Save… (E-posta)")).toEqual(["dont", "save", "e", "posta"]);
    expect(findPhrase(tokenize("Hemen Satın Alın"), phrase("satin al*"))).toBe(1);
    expect(findPhrase(tokenize("Satın"), phrase("satin al*"))).toBe(-1);
    expect(matchAny(tokenize("Mesajı Gönderin"), phrases(["yolla", "gonder*"]))?.source).toBe("gonder*");
    expect(matchAny(tokenize("Kaydet"), phrases(["yolla", "gonder*"]))).toBeUndefined();
    expect(truncate("abcdef", 4)).toBe("abc…");
    expect(truncate("abc", 4)).toBe("abc");
  });
});

describe("end to end with the protocol fixtures (Mail compose window)", () => {
  const snapshot = fixtureAxSnapshot();
  const find = (ref: string, node: AXNode = snapshot.root): AXNode | undefined => {
    if (node.ref === ref) return node;
    for (const child of node.children) {
      const hit = find(ref, child);
      if (hit) return hit;
    }
    return undefined;
  };
  const describe_ = (ref: string): TargetInfo => {
    const n = find(ref)!;
    return { source: "ax", role: n.subrole ?? n.role, label: n.label, secure: n.secure, context: snapshot.app.windowTitle };
  };
  const guard = createActionGuard();
  const base = { sessionId: "s1", workspaceId: "ws_demo", app: fixtureMailApp, policy: fixturePolicy() };

  it("typing the subject and body is allowed without confirmation", async () => {
    const subject = await guard.evaluate({ ...base, userRequest: "Email Ada that the report is ready", action: act({ type: "type", target: { ref: "e3" }, text: "Report ready" }), target: describe_("e3") });
    expect(subject).toMatchObject({ verdict: "allow", actionClass: "reversible", confirmationSeconds: 0 });
    const body = await guard.evaluate({ ...base, userRequest: "Email Ada that the report is ready", action: act({ type: "type", target: { ref: "e4" }, text: "Hi Ada,\nthe report is ready." }), target: describe_("e4") });
    expect(body.verdict).toBe("allow");
  });

  it("clicking Send pauses for the 3 s confirmation", async () => {
    const d = await guard.evaluate({ ...base, userRequest: "Email Ada that the report is ready and send it", action: act({ type: "click", target: { ref: "e5" } }), target: describe_("e5") });
    expect(d).toMatchObject({ verdict: "confirm", riskCategory: "send", confirmationMode: "countdown", confirmationSeconds: 3 });
  });

  it("typing into the secure Password field is vetoed and handed to the user", async () => {
    const d = await guard.evaluate({ ...base, userRequest: "type my password", action: act({ type: "type", target: { ref: "e6" }, text: "hunter2" }), target: describe_("e6") });
    expect(d).toMatchObject({ verdict: "block", handoff: true, riskCategory: "credential", ruleId: "hard.secure_field" });
  });

  it("the fixture blocklist keeps the agent out of 1Password", async () => {
    const d = await guard.evaluate({ ...base, userRequest: "open 1Password", action: act({ type: "launch", bundleId: "com.1password.1password" }) });
    expect(d).toMatchObject({ verdict: "block", handoff: true });
  });
});
