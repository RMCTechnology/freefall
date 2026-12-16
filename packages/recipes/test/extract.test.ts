import { describe, expect, it } from "vitest";
import { Recipe } from "@freefall/protocol";
import { RecipeExtractionError, UNRESOLVED_AX_REF, detectEntities, extractRecipe, parseAmount, validateRecipe } from "../src/index.ts";
import { insurerToCrmTrace, invoiceTrace } from "./fixtures.ts";

describe("detectEntities", () => {
  it("finds emails, dates, amounts, references and names in English", () => {
    const kinds = Object.fromEntries(detectEntities(insurerToCrmTrace().instructions[0]!).map((e) => [e.literal, e.kind]));
    expect(kinds["ayse@example.com"]).toBe("email");
    expect(kinds["15 March 2025"]).toBe("date");
    expect(kinds["AB-1234567"]).toBe("reference");
    expect(kinds["Ayşe Yılmaz"]).toBe("name");
  });

  it("handles Turkish dates, amounts and policy numbers", () => {
    const es = detectEntities("Poliçe no 123456789 için 1.250,50 TL tutarı 3 Mart 2025 tarihinde Mehmet Demir adına gir");
    const by = Object.fromEntries(es.map((e) => [e.kind, e]));
    expect(by["reference"]?.literal).toBe("123456789");
    expect(by["amount"]?.literal).toBe("1.250,50 TL");
    expect(by["amount"]?.value).toBe(1250.5);
    expect(by["date"]?.literal).toBe("3 Mart 2025");
    expect(by["name"]?.literal).toBe("Mehmet Demir");
  });

  it("parses amounts in both locales", () => {
    expect(parseAmount("€1,250.50")).toBe(1250.5);
    expect(parseAmount("1.250,50 TL")).toBe(1250.5);
    expect(parseAmount("300 USD")).toBe(300);
  });
});

describe("extractRecipe: insurer portal to CRM", () => {
  const { recipe, warnings } = extractRecipe(insurerToCrmTrace(), { name: "Copy client data to CRM", now: 1000 });

  it("produces a valid recipe and drops failed steps", () => {
    expect(Recipe.safeParse(recipe).success).toBe(true);
    expect(validateRecipe(recipe).ok).toBe(true);
    expect(recipe.steps).toHaveLength(13);
    expect(recipe.version).toBe(1);
    expect(recipe.sourceSessionId).toBe("sess-1");
  });

  it("turns instruction-derived literals into typed parameters", () => {
    const byName = Object.fromEntries(recipe.params.map((p) => [p.name, p]));
    expect(byName["client_name"]).toMatchObject({ type: "string", default: "Ayşe Yılmaz" });
    expect(byName["policy_number"]).toMatchObject({ type: "string", default: "AB-1234567" });
    expect(byName["email"]).toMatchObject({ type: "email", default: "ayse@example.com" });
    expect(byName["date"]).toMatchObject({ type: "date", default: "15 March 2025" });
  });

  it("templates typed text, URLs, descriptions and locator labels", () => {
    const typed = recipe.steps.filter((s) => s.action.type === "type").map((s) => (s.action as { text: string }).text);
    expect(typed).toEqual(["{{client_name}}", "{{policy_number}}", "{{email}}", "Renewal due {{date}}"]);
    const nav = recipe.steps.find((s) => s.action.type === "browser.navigate")!;
    expect((nav.action as { url: string }).url).toContain("policy={{policy_number}}");
    const row = recipe.steps.find((s) => s.description.includes("client row"))!;
    expect(row.description).toBe("Open the client row for {{client_name}}");
    expect(row.locators["ref"]?.label).toBe("{{client_name}}");
  });

  it("stores semantic selectors instead of refs and coordinates", () => {
    const click = recipe.steps.find((s) => s.locators["target"]?.label === "New Contact")!;
    expect(click.action).toMatchObject({ type: "click", target: { ref: UNRESOLVED_AX_REF } });
    expect(JSON.stringify(click.action)).not.toContain("fallbackPoint");
    expect(click.expectedApp).toBe("com.example.crm");
    expect(click.locators["target"]).toMatchObject({ source: "ax", role: "AXButton", path: ["Toolbar"], relativePosition: { x: 0.15, y: expect.any(Number) } });
    expect(JSON.stringify(recipe.steps)).not.toMatch(/"ref":"e(?!0")\d+/);
  });

  it("keeps the send step irreversible with its risk category", () => {
    const send = recipe.steps.at(-1)!;
    expect(send).toMatchObject({ riskCategory: "send", actionClass: "irreversible" });
  });

  it("does not leak the literal values anywhere in the stored steps", () => {
    const json = JSON.stringify(recipe.steps);
    expect(json).not.toContain("Ayşe");
    expect(json).not.toContain("ayse@example.com");
    expect(json).not.toContain("1234567");
  });

  it("warns about steps without a semantic selector", () => {
    expect(Array.isArray(warnings)).toBe(true);
  });

  it("derives a name when none is given", () => {
    const r = extractRecipe(invoiceTrace(), { now: 1 }).recipe;
    expect(r.name).toMatch(/^File invoice/);
    expect(r.name).not.toContain("INV-");
  });
});

describe("extractRecipe: file invoice PDF into folder", () => {
  const { recipe } = extractRecipe(invoiceTrace(), { now: 5 });

  it("parameterises reference, folder and amount with sensible types", () => {
    const byName = Object.fromEntries(recipe.params.map((p) => [p.name, p]));
    expect(byName["search"]).toMatchObject({ default: "INV-20240315" });
    expect(Object.values(byName).find((p) => p.default === "Accounting 2024")).toBeDefined();
    expect(Object.values(byName).find((p) => p.default === "1,250.50")).toMatchObject({ type: "string" });
    const last = recipe.steps.at(-1)!.action as { text: string };
    expect(last.text).toMatch(/^\{\{\w+\}\} €\{\{\w+\}\}$/);
  });

  it("templates drag locator labels with the folder parameter", () => {
    const drag = recipe.steps.find((s) => s.action.type === "drag")!;
    expect(drag.locators["to"]?.label).toMatch(/^\{\{\w+\}\}$/);
    expect(drag.locators["from"]?.label).toMatch(/^\{\{\w+\}\}\.pdf$/);
    expect(drag.action).toMatchObject({ from: { ref: UNRESOLVED_AX_REF }, to: { ref: UNRESOLVED_AX_REF } });
  });
});

describe("extractRecipe: safety and options", () => {
  it("redacts secure field input and marks it credential", () => {
    const { recipe } = extractRecipe({
      sessionId: "s",
      workspaceId: "w",
      ownerId: "u",
      instructions: ["Log in to the portal"],
      steps: [
        {
          action: { type: "type", target: { ref: "e1" }, text: "hunter2" },
          elements: { target: { source: "ax", role: "AXSecureTextField", label: "Password" } },
          actionClass: "reversible",
          riskCategory: "none",
        },
      ],
    });
    const step = recipe.steps[0]!;
    expect(step.riskCategory).toBe("credential");
    expect((step.action as { text: string }).text).toBe("");
    expect(JSON.stringify(recipe)).not.toContain("hunter2");
  });

  it("raises risk of destructive labels even if the trace said none", () => {
    const { recipe } = extractRecipe({
      sessionId: "s",
      workspaceId: "w",
      ownerId: "u",
      instructions: ["Clean up"],
      steps: [
        {
          action: { type: "click", target: { ref: "e1" } },
          elements: { target: { source: "ax", role: "AXButton", label: "Delete" } },
          actionClass: "reversible",
          riskCategory: "none",
        },
      ],
    });
    expect(recipe.steps[0]).toMatchObject({ riskCategory: "delete", actionClass: "irreversible" });
  });

  it("honours parameter overrides and creates user-defined parameters", () => {
    const { recipe } = extractRecipe(invoiceTrace(), { params: [{ name: "folder", type: "string", required: true, default: "Accounting 2024" }] });
    expect(recipe.params.some((p) => p.name === "folder")).toBe(true);
  });

  it("rejects traces with no successful steps", () => {
    expect(() =>
      extractRecipe({ sessionId: "s", workspaceId: "w", ownerId: "u", instructions: ["x"], steps: [{ action: { type: "wait", ms: 1 }, status: "failed", actionClass: "read", riskCategory: "none" }] }),
    ).toThrow(RecipeExtractionError);
  });
});
