import { describe, expect, it } from "vitest";
import {
  ACTION_TYPES,
  Action,
  CONFIRMATION_RISKS,
  HARD_BLOCKED_RISKS,
  KeyName,
  RiskCategory,
  Target,
  isHardBlocked,
  requiresConfirmation,
  type ActionInput,
} from "../src/index.ts";

const samples: ActionInput[] = [
  { type: "click", target: { ref: "e5" } },
  { type: "click", target: { point: { x: 10, y: 20 } }, button: "right", clickCount: 2, modifiers: ["cmd"] },
  { type: "type", target: { ref: "e3", fallbackPoint: { x: 300, y: 200 } }, text: "Renewal quote", clearFirst: true },
  { type: "key", keys: ["cmd", "s"] },
  { type: "scroll", dy: 400 },
  { type: "drag", from: { ref: "e1" }, to: { point: { x: 1, y: 2 } } },
  { type: "menu", path: ["File", "Export as PDF…"] },
  { type: "launch", bundleId: "com.microsoft.Excel" },
  { type: "script", language: "applescript", source: 'tell application "Mail" to activate' },
  { type: "wait", ms: 250 },
  { type: "settle" },
  { type: "browser.navigate", url: "https://example.com" },
  { type: "browser.click", ref: "d4", tabId: 17 },
  { type: "browser.fill", ref: "d2", value: "POL-123" },
];

describe("Action", () => {
  it("parses one sample of every action type", () => {
    const types = samples.map((s) => Action.parse(s).type);
    expect(new Set(types)).toEqual(new Set(ACTION_TYPES));
  });

  it("applies defaults", () => {
    const click = Action.parse({ type: "click", target: { ref: "e1" } });
    expect(click).toMatchObject({ button: "left", clickCount: 1 });
    const type = Action.parse({ type: "type", text: "hi" });
    expect(type).toMatchObject({ clearFirst: false });
  });

  it("rejects invalid actions", () => {
    expect(Action.safeParse({ type: "launch" }).success).toBe(false);
    expect(Action.safeParse({ type: "click", target: { ref: "e1" }, clickCount: 4 }).success).toBe(false);
    expect(Action.safeParse({ type: "wait", ms: 60_000 }).success).toBe(false);
    expect(Action.safeParse({ type: "teleport" }).success).toBe(false);
    expect(Action.safeParse({ type: "browser.click", ref: "e1" }).success).toBe(false);
  });
});

describe("Target", () => {
  it("accepts the three shapes", () => {
    expect(Target.safeParse({ ref: "e1" }).success).toBe(true);
    expect(Target.safeParse({ point: { x: 1, y: 1 } }).success).toBe(true);
    expect(Target.safeParse({ ref: "e1", fallbackPoint: { x: 1, y: 1 } }).success).toBe(true);
  });
  it("rejects ambiguous or empty targets", () => {
    expect(Target.safeParse({}).success).toBe(false);
    expect(Target.safeParse({ ref: "e1", point: { x: 1, y: 1 } }).success).toBe(false);
    expect(Target.safeParse({ fallbackPoint: { x: 1, y: 1 } }).success).toBe(false);
  });
});

describe("KeyName", () => {
  it("accepts modifiers, named keys and single characters", () => {
    for (const k of ["cmd", "shift", "return", "f12", "a", "1", "/", "ş"]) expect(KeyName.safeParse(k).success).toBe(true);
  });
  it("rejects unknown names", () => {
    for (const k of ["command", "", " ", "ab", "F12"]) expect(KeyName.safeParse(k).success).toBe(false);
  });
});

describe("risk helpers", () => {
  it("classifies every risk category exactly once", () => {
    for (const r of RiskCategory.options) {
      const flags = [requiresConfirmation(r), isHardBlocked(r)].filter(Boolean).length;
      expect(flags).toBeLessThanOrEqual(1);
    }
    expect(CONFIRMATION_RISKS).toContain("send");
    expect(HARD_BLOCKED_RISKS).toEqual(["credential", "payment"]);
    expect(requiresConfirmation("none")).toBe(false);
  });
});
