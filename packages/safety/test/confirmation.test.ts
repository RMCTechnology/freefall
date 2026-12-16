import { describe, expect, it } from "vitest";
import { CONFIRMATION_RISKS, DEFAULT_CONFIRMATION_SECONDS, type ActionClass, type Policy, type RiskCategory } from "@freefall/protocol";
import { buildConfirmationPrompt, resolveConfirmation, sanitizeConfirmationPolicy, stricterMode } from "../src/index.ts";
import { MAIL, SAFARI, app, openPolicy } from "./helpers.ts";

const conf = (c: Partial<Policy["confirmation"]>): Pick<Policy, "confirmation"> => ({
  confirmation: { defaultMode: "countdown", defaultSeconds: 3, overrides: [], ...c },
});

describe("resolveConfirmation", () => {
  it.each(CONFIRMATION_RISKS)("irreversible %s: 3 s countdown by default", (risk) => {
    const d = resolveConfirmation({ actionClass: "irreversible", riskCategory: risk, policy: openPolicy() });
    expect(d).toMatchObject({ required: true, hardBlocked: false, mode: "countdown", seconds: DEFAULT_CONFIRMATION_SECONDS });
    expect(DEFAULT_CONFIRMATION_SECONDS).toBe(3);
  });

  it("read and reversible actions need no confirmation", () => {
    expect(resolveConfirmation({ actionClass: "read", riskCategory: "none" })).toMatchObject({ required: false, seconds: 0 });
    expect(resolveConfirmation({ actionClass: "reversible", riskCategory: "none", policy: openPolicy() })).toMatchObject({ required: false, seconds: 0 });
  });

  it("an irreversible action with no risk category still confirms", () => {
    expect(resolveConfirmation({ actionClass: "irreversible", riskCategory: "none" }).required).toBe(true);
  });

  it("a confirmable risk category confirms even if the class was mislabelled", () => {
    for (const risk of CONFIRMATION_RISKS) {
      expect(resolveConfirmation({ actionClass: "reversible", riskCategory: risk }).required).toBe(true);
      expect(resolveConfirmation({ actionClass: "read", riskCategory: risk }).required).toBe(true);
    }
  });

  it.each(["credential", "payment"] as RiskCategory[])("%s is hard-blocked and no policy makes it confirmable", (risk) => {
    const policy = conf({ defaultMode: "countdown", overrides: [{ riskCategory: risk, mode: "countdown", seconds: 1 }] });
    const d = resolveConfirmation({ actionClass: "irreversible", riskCategory: risk, policy, appRules: [{ bundleId: "*", mode: "countdown", seconds: 1 }], app: SAFARI });
    expect(d).toMatchObject({ required: false, hardBlocked: true, seconds: 0 });
  });

  it("workspace policy can lengthen the countdown and require explicit approval", () => {
    expect(resolveConfirmation({ actionClass: "irreversible", riskCategory: "send", policy: conf({ defaultSeconds: 8 }) })).toMatchObject({ seconds: 8, mode: "countdown" });
    expect(resolveConfirmation({ actionClass: "irreversible", riskCategory: "send", policy: conf({ defaultMode: "explicit" }) })).toMatchObject({ mode: "explicit" });
    const withOverride = conf({ overrides: [{ riskCategory: "delete", mode: "explicit", seconds: 5 }] });
    expect(resolveConfirmation({ actionClass: "irreversible", riskCategory: "delete", policy: withOverride })).toMatchObject({ mode: "explicit", seconds: 5 });
    expect(resolveConfirmation({ actionClass: "irreversible", riskCategory: "send", policy: withOverride })).toMatchObject({ mode: "countdown", seconds: 3 });
  });

  it("no policy can shorten the countdown below 3 s or weaken the mode", () => {
    const weak = conf({ defaultSeconds: 1, overrides: [{ riskCategory: "send", mode: "countdown", seconds: 1 }] });
    expect(resolveConfirmation({ actionClass: "irreversible", riskCategory: "send", policy: weak })).toMatchObject({ required: true, seconds: 3 });
    // An override cannot undo a stricter default.
    const mixed = conf({ defaultMode: "explicit", defaultSeconds: 10, overrides: [{ riskCategory: "send", mode: "countdown", seconds: 2 }] });
    expect(resolveConfirmation({ actionClass: "irreversible", riskCategory: "send", policy: mixed })).toMatchObject({ mode: "explicit", seconds: 10 });
    // Out-of-range values are clamped, never trusted.
    expect(resolveConfirmation({ actionClass: "irreversible", riskCategory: "send", policy: conf({ defaultSeconds: 9999 }) }).seconds).toBe(30);
    expect(resolveConfirmation({ actionClass: "irreversible", riskCategory: "send", policy: conf({ defaultSeconds: Number.NaN }) }).seconds).toBe(3);
    expect(resolveConfirmation({ actionClass: "irreversible", riskCategory: "send", policy: conf({ defaultSeconds: -5 }) }).seconds).toBe(3);
  });

  it("is monotone: every added rule keeps or raises strictness", () => {
    const classes: ActionClass[] = ["read", "reversible", "irreversible"];
    const risks: RiskCategory[] = ["none", ...CONFIRMATION_RISKS];
    const rank = (d: ReturnType<typeof resolveConfirmation>): number => (d.required ? 1 : 0) * 1000 + (d.mode === "explicit" && d.required ? 100 : 0) + d.seconds;
    for (const actionClass of classes) {
      for (const riskCategory of risks) {
        const base = resolveConfirmation({ actionClass, riskCategory, app: MAIL });
        const variants = [
          resolveConfirmation({ actionClass, riskCategory, app: MAIL, policy: conf({ defaultSeconds: 1 }) }),
          resolveConfirmation({ actionClass, riskCategory, app: MAIL, policy: conf({ overrides: [{ riskCategory, mode: "countdown", seconds: 1 }] }) }),
          resolveConfirmation({ actionClass, riskCategory, app: MAIL, appRules: [{ bundleId: "com.apple.mail", seconds: 1, mode: "countdown" }] }),
          resolveConfirmation({ actionClass, riskCategory, app: MAIL, derivedFromScreenText: true }),
          resolveConfirmation({ actionClass, riskCategory, app: MAIL, injectionFlagged: true }),
          resolveConfirmation({ actionClass, riskCategory, app: MAIL, intentUnclear: true }),
        ];
        for (const v of variants) expect(rank(v)).toBeGreaterThanOrEqual(rank(base));
      }
    }
  });

  it("per-app rules add strictness for matching apps only", () => {
    const rules = [
      { bundleId: "com.apple.mail", mode: "explicit" as const, seconds: 6 },
      { bundleId: "com.bank.*", confirmReversible: true, seconds: 10 },
      { bundleId: "com.apple.Safari", risks: ["publish" as const], mode: "explicit" as const },
    ];
    expect(resolveConfirmation({ actionClass: "irreversible", riskCategory: "send", app: MAIL, appRules: rules })).toMatchObject({ mode: "explicit", seconds: 6 });
    expect(resolveConfirmation({ actionClass: "irreversible", riskCategory: "send", app: SAFARI, appRules: rules })).toMatchObject({ mode: "countdown", seconds: 3 });
    expect(resolveConfirmation({ actionClass: "irreversible", riskCategory: "publish", app: SAFARI, appRules: rules })).toMatchObject({ mode: "explicit" });
    expect(resolveConfirmation({ actionClass: "reversible", riskCategory: "none", app: app("com.bank.mobile"), appRules: rules })).toMatchObject({ required: true, seconds: 10 });
    expect(resolveConfirmation({ actionClass: "read", riskCategory: "none", app: app("com.bank.mobile"), appRules: rules }).required).toBe(false);
    expect(resolveConfirmation({ actionClass: "reversible", riskCategory: "none", app: MAIL, appRules: rules }).required).toBe(false);
  });

  it("actions derived from flagged screen text need an explicit yes, even when reversible", () => {
    expect(resolveConfirmation({ actionClass: "reversible", riskCategory: "none", injectionFlagged: true })).toMatchObject({ required: true, mode: "explicit", seconds: 3 });
    expect(resolveConfirmation({ actionClass: "irreversible", riskCategory: "send", injectionFlagged: true })).toMatchObject({ required: true, mode: "explicit" });
    expect(resolveConfirmation({ actionClass: "irreversible", riskCategory: "send", derivedFromScreenText: true })).toMatchObject({ required: true, mode: "explicit" });
    expect(resolveConfirmation({ actionClass: "reversible", riskCategory: "none", derivedFromScreenText: true }).required).toBe(false);
    expect(resolveConfirmation({ actionClass: "read", riskCategory: "none", injectionFlagged: true }).required).toBe(false);
  });

  it("unclear intent turns an irreversible countdown into an explicit confirmation", () => {
    expect(resolveConfirmation({ actionClass: "irreversible", riskCategory: "delete", intentUnclear: true })).toMatchObject({ required: true, mode: "explicit" });
  });
});

describe("sanitizeConfirmationPolicy", () => {
  it("raises short countdowns and drops overrides for hard-blocked categories", () => {
    const { confirmation, adjustments } = sanitizeConfirmationPolicy({
      defaultMode: "countdown",
      defaultSeconds: 1,
      overrides: [
        { riskCategory: "payment", mode: "countdown", seconds: 5 },
        { riskCategory: "credential", mode: "explicit", seconds: 5 },
        { riskCategory: "send", mode: "countdown", seconds: 2 },
        { riskCategory: "delete", mode: "explicit", seconds: 10 },
      ],
    });
    expect(confirmation.defaultSeconds).toBe(3);
    expect(confirmation.overrides).toEqual([
      { riskCategory: "send", mode: "countdown", seconds: 3 },
      { riskCategory: "delete", mode: "explicit", seconds: 10 },
    ]);
    expect(adjustments).toHaveLength(4);
  });

  it("leaves a compliant policy untouched", () => {
    const input = openPolicy().confirmation;
    expect(sanitizeConfirmationPolicy(input)).toEqual({ confirmation: input, adjustments: [] });
  });
});

describe("prompts", () => {
  it("stricterMode", () => {
    expect(stricterMode("countdown", "countdown")).toBe("countdown");
    expect(stricterMode("countdown", "explicit")).toBe("explicit");
    expect(stricterMode("explicit", "countdown")).toBe("explicit");
  });

  it("builds spoken prompts in English and Turkish", () => {
    expect(buildConfirmationPrompt({ riskCategory: "send", mode: "countdown", seconds: 3, lang: "en" })).toBe('I\'m about to send this. Going ahead in 3 seconds; say "stop" to cancel.');
    expect(buildConfirmationPrompt({ riskCategory: "delete", mode: "explicit", seconds: 5, lang: "en" })).toBe('I\'m about to delete this. Say "yes" to go ahead or "no" to cancel.');
    expect(buildConfirmationPrompt({ riskCategory: "send", mode: "countdown", seconds: 3, lang: "tr" })).toBe('Şimdi bunu göndermek üzereyim. 3 saniye içinde devam edeceğim; durdurmak için "dur" deyin.');
    expect(buildConfirmationPrompt({ riskCategory: "delete", mode: "explicit", seconds: 5, lang: "tr" })).toContain('"evet"');
    expect(buildConfirmationPrompt({ riskCategory: "send", mode: "countdown", seconds: 3, lang: "en", description: "Send the email to Ada." })).toContain("I'm about to: Send the email to Ada.");
  });

  it.each(["none", "send", "submit", "delete", "purchase", "publish", "settings_change", "credential", "payment"] as RiskCategory[])("has wording for %s in both languages", (risk) => {
    for (const lang of ["en", "tr"] as const) {
      for (const mode of ["countdown", "explicit"] as const) {
        expect(buildConfirmationPrompt({ riskCategory: risk, mode, seconds: 3, lang }).length).toBeGreaterThan(20);
      }
    }
  });
});
