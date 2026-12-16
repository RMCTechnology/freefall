import { describe, expect, it } from "vitest";
import type { PlanTier } from "@freefall/protocol";
import {
  InMemoryRecipeStore,
  RecipeEntitlementError,
  RecipeImportError,
  RecipePermissionError,
  RecipeService,
  SHARED_OWNER_ID,
  SqliteRecipeStore,
  exportRecipe,
  extractRecipe,
  importRecipe,
  rankByName,
  resolveByName,
  scoreName,
  validateRecipe,
  type VersionedRecipeStore,
} from "../src/index.ts";
import { insurerToCrmTrace, invoiceTrace } from "./fixtures.ts";

const stores: Array<[string, () => VersionedRecipeStore]> = [
  ["memory", () => new InMemoryRecipeStore()],
  ["sqlite", () => new SqliteRecipeStore(":memory:")],
];

describe.each(stores)("%s store", (_n, make) => {
  it("saves, lists, finds by name and deletes with workspace isolation", async () => {
    const store = make();
    const a = extractRecipe(insurerToCrmTrace(), { name: "Copy client data", now: 1 }).recipe;
    await store.save(a);
    expect((await store.list("ws-1", "user-1")).map((r) => r.name)).toEqual(["Copy client data"]);
    expect(await store.list("ws-2", "user-1")).toEqual([]);
    expect(await store.list("ws-1", "someone-else")).toEqual([]);
    expect((await store.findByName("ws-1", "user-1", "copy CLIENT data"))?.id).toBe(a.id);
    expect(await store.get("ws-1", a.id)).toEqual(a);
    expect(await store.get("ws-2", a.id)).toBeUndefined();
    await store.delete("ws-1", a.id);
    expect(await store.get("ws-1", a.id)).toBeUndefined();
  });

  it("shows shared recipes to everyone and keeps version history", async () => {
    const store = make();
    const r = { ...extractRecipe(invoiceTrace(), { name: "File invoice", now: 1 }).recipe, ownerId: SHARED_OWNER_ID };
    await store.save(r);
    await store.save({ ...r, version: 2, updatedAt: 9 });
    expect((await store.list("ws-1", "anyone")).length).toBe(1);
    expect((await store.get("ws-1", r.id))?.version).toBe(2);
    expect((await store.history("ws-1", r.id)).map((h) => h.version)).toEqual([1]);
  });
});

describe("validation, import and export", () => {
  it("round-trips through JSON and re-homes the recipe", () => {
    const r = extractRecipe(insurerToCrmTrace(), { name: "X", now: 1 }).recipe;
    const json = exportRecipe(r);
    expect(json).not.toContain("user-1");
    expect(json).not.toContain("sess-1");
    const { recipe } = importRecipe(json, { workspaceId: "ws-9", ownerId: "u-9", now: 50 });
    expect(recipe).toMatchObject({ workspaceId: "ws-9", ownerId: "u-9", version: 1, createdAt: 50 });
    expect(recipe.id).not.toBe(r.id);
    expect(recipe.steps).toEqual(r.steps);
  });

  it("rejects bad imports and undeclared or script placeholders", () => {
    expect(() => importRecipe("nope", { workspaceId: "w", ownerId: "u" })).toThrow(RecipeImportError);
    expect(() => importRecipe(JSON.stringify({ format: "other" }), { workspaceId: "w", ownerId: "u" })).toThrow(RecipeImportError);
    const r = extractRecipe(invoiceTrace(), { now: 1 }).recipe;
    const undeclared = { ...r, steps: [{ ...r.steps[0]!, description: "Hello {{ghost}}" }] };
    expect(validateRecipe(undeclared)).toMatchObject({ ok: false });
    const script = {
      ...r,
      steps: [{ id: "s", description: "s", action: { type: "script", language: "applescript", source: "tell app {{folder}}" }, locators: {}, actionClass: "reversible", riskCategory: "none" }],
    };
    const res = validateRecipe(script);
    expect(res.ok).toBe(false);
  });

  it("hardens imported risk categories", () => {
    const r = extractRecipe(insurerToCrmTrace(), { now: 1 }).recipe;
    const send = r.steps.at(-1)!;
    send.riskCategory = "none";
    send.actionClass = "reversible";
    const { recipe } = importRecipe(exportRecipe(r), { workspaceId: "w", ownerId: "u" });
    expect(recipe.steps.at(-1)).toMatchObject({ riskCategory: "send", actionClass: "irreversible" });
  });
});

describe("name matching (EN/TR)", () => {
  const items = [{ name: "File invoice PDF into folder" }, { name: "Copy client data to CRM" }, { name: "Fatura PDF dosyala" }, { name: "Müşteri bilgilerini CRM'e kopyala" }];

  it("matches spoken English with command words and typos", () => {
    expect(resolveByName("run the invoice filing recipe", items.slice(0, 2))).toMatchObject({ status: "match", item: { name: "File invoice PDF into folder" } });
    expect(resolveByName("copy client date to crm", items.slice(0, 2))).toMatchObject({ status: "match", item: { name: "Copy client data to CRM" } });
  });

  it("matches Turkish with suffixes, missing diacritics and dotted/dotless i", () => {
    expect(resolveByName("fatura pdf dosyala tarifini çalıştır", items)).toMatchObject({ status: "match", item: { name: "Fatura PDF dosyala" } });
    expect(resolveByName("musteri bilgilerini crm kopyala", items)).toMatchObject({ status: "match", item: { name: "Müşteri bilgilerini CRM'e kopyala" } });
    expect(scoreName("MÜŞTERİ BİLGİLERİNİ", "Müşteri bilgilerini CRM'e kopyala")).toBeGreaterThan(0.6);
  });

  it("reports ambiguity and no match", () => {
    expect(resolveByName("invoice", [{ name: "File invoice" }, { name: "Send invoice" }])).toMatchObject({ status: "ambiguous" });
    expect(resolveByName("weather forecast", items)).toEqual({ status: "none" });
    expect(rankByName("invoice", items)[0]?.item.name).toBe("File invoice PDF into folder");
  });
});

describe("RecipeService", () => {
  const make = (plan: PlanTier = "pro") => {
    const store = new InMemoryRecipeStore();
    let t = 100;
    const svc = new RecipeService({ store, getPlan: async () => plan, now: () => t++ });
    return { svc, store };
  };
  const member = { workspaceId: "ws-1", userId: "user-1", role: "member" as const };
  const admin = { workspaceId: "ws-1", userId: "boss", role: "admin" as const };

  it("blocks personal plans and allows pro, business and enterprise", async () => {
    await expect(make("personal").svc.list(member)).rejects.toBeInstanceOf(RecipeEntitlementError);
    await expect(make("personal").svc.saveFromTrace(member, insurerToCrmTrace())).rejects.toMatchObject({ code: "recipes_not_entitled" });
    for (const p of ["pro", "business", "enterprise"] as const) await expect(make(p).svc.list(member)).resolves.toEqual([]);
  });

  it("accepts a custom entitlement check", async () => {
    const svc = new RecipeService({ store: new InMemoryRecipeStore(), getPlan: async () => "business", entitlement: async (_p, ws) => ws !== "ws-1" });
    expect(await svc.isEntitled("ws-1")).toBe(false);
    expect(await svc.isEntitled("ws-2")).toBe(true);
  });

  it("saves from a trace, bumps the version on re-save and runs by fuzzy name", async () => {
    const { svc, store } = make();
    const first = await svc.saveFromTrace(member, insurerToCrmTrace(), { name: "Copy client data to CRM" });
    expect(first.saved.version).toBe(1);
    const second = await svc.saveFromTrace(member, insurerToCrmTrace(), { name: "copy client data to crm" });
    expect(second.saved).toMatchObject({ id: first.saved.id, version: 2, createdAt: first.saved.createdAt });
    expect((await store.history("ws-1", first.saved.id)).length).toBe(1);

    const run = await svc.prepareRun(member, { name: "run the copy client data recipe" }, { client_name: "Zeynep Kaya" });
    expect(run.status).toBe("ready");
    if (run.status === "ready") expect(run.plan.steps.find((s) => s.action.type === "type")).toMatchObject({ action: { text: "Zeynep Kaya" } });

    expect((await svc.prepareRun(member, { name: "unrelated thing" })).status).toBe("not_found");
    expect((await svc.prepareRun(member, { recipeId: first.saved.id }, { email: "bad" })).status).toBe("invalid_args");
  });

  it("scopes per-user recipes and shared workspace recipes", async () => {
    const { svc } = make("business");
    const mine = await svc.saveFromTrace(member, insurerToCrmTrace(), { name: "Mine" });
    // Members cannot publish shared recipes (security review R-04); admins can.
    await expect(svc.saveFromTrace(member, invoiceTrace(), { name: "Team invoice flow", scope: "shared" })).rejects.toBeInstanceOf(RecipePermissionError);
    await expect(svc.import(member, await svc.export(member, mine.saved.id), "shared")).rejects.toBeInstanceOf(RecipePermissionError);
    const shared = await svc.saveFromTrace(admin, invoiceTrace(), { name: "Team invoice flow", scope: "shared" });
    const other = { workspaceId: "ws-1", userId: "user-2", role: "member" as const };
    expect((await svc.list(other)).map((r) => r.name)).toEqual(["Team invoice flow"]);
    expect(await svc.get(other, mine.saved.id)).toBeUndefined();
    expect(await svc.get(other, shared.saved.id)).toBeDefined();
    await expect(svc.delete(other, shared.saved.id)).rejects.toBeInstanceOf(RecipePermissionError);
    await expect(svc.saveFromTrace(other, invoiceTrace(), { name: "Team invoice flow", scope: "shared" })).rejects.toBeInstanceOf(RecipePermissionError);
    expect(await svc.delete(admin, shared.saved.id)).toBe(true);
    expect(await svc.delete(member, mine.saved.id)).toBe(true);
  });

  it("imports and exports through the service", async () => {
    const { svc } = make();
    const { saved } = await svc.saveFromTrace(member, insurerToCrmTrace(), { name: "Src" });
    const json = await svc.export(member, saved.id);
    const { recipe } = await svc.import({ ...member, userId: "user-3" }, json);
    expect(recipe.ownerId).toBe("user-3");
  });
});
