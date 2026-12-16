import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { mockFetch, type Call, me, renderConsole, seedSession, usageSummary, WS } from "./helpers.tsx";

const seat = (over: Record<string, unknown> = {}) => ({ id: "seat_1", workspaceId: WS, userId: "u2", email: "ann@example.com", displayName: "Ann", role: "member", status: "active", createdAt: 1, ...over });
const policy = (over: Record<string, unknown> = {}) => ({
  workspaceId: WS,
  appAllowlist: [],
  appBlocklist: ["com.agilebits.onepassword7"],
  confirmation: { defaultMode: "countdown", defaultSeconds: 3, overrides: [] },
  allowScripts: true,
  allowFrameStreaming: true,
  retention: { historyDays: 30, auditDays: 365 },
  updatedAt: 1,
  ...over,
});
const ref = (over: Record<string, unknown> = {}) => ({ provider: "mock", model: "m1", hosting: "cloud", region: "eu", ...over });
const workspace = (over: Record<string, unknown> = {}) => ({
  id: WS,
  name: "Acme",
  plan: "business",
  region: "eu",
  modelConfig: { planner: ref(), guard: ref(), voice: ref() },
  defaultLocale: "auto",
  createdAt: 1,
  updatedAt: 1,
  ...over,
});
const providers = { providers: [{ id: "mock", displayName: "Mock", kinds: ["planner", "guard", "voice", "tts", "injection", "vision"], hosting: ["cloud", "eu_hosted", "on_prem"], regions: ["eu", "uk"], models: [{ id: "m1", kinds: ["planner"] }], configured: true, requiresEndpoint: false }] };

beforeEach(() => {
  window.location.hash = "";
  seedSession();
});

describe("sign-in", () => {
  it("shows the login form, verifies the token and opens the console", async () => {
    window.sessionStorage.clear();
    const m = mockFetch({ "GET /v1/me": me(), [`GET /v1/workspaces/${WS}/usage`]: { workspace: usageSummary(), seats: [] }, [`GET /v1/workspaces/${WS}/seats`]: { seats: [seat()] } });
    renderConsole({ fetch: m.fetch });
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Access token"), "my-token");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByRole("heading", { name: "Overview" })).toBeInTheDocument();
    expect(m.calls[0]?.auth).toBe("Bearer my-token");
    expect(window.sessionStorage.getItem("freefall.admin.session")).toContain("my-token");
  });

  it("rejects member tokens and shows API errors", async () => {
    window.sessionStorage.clear();
    const m = mockFetch({ "GET /v1/me": me("member") });
    renderConsole({ fetch: m.fetch });
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Access token"), "t");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("not an owner or admin");
    expect(window.sessionStorage.getItem("freefall.admin.session")).toBeNull();
  });

  it("returns to the login form when the gateway answers 401", async () => {
    const m = mockFetch({ "GET /v1/me": () => ({ status: 401, json: { error: { code: "unauthorized", message: "expired" } } }) });
    renderConsole({ fetch: m.fetch });
    expect(await screen.findByRole("heading", { name: "Sign in to the admin console" })).toBeInTheDocument();
  });
});

describe("overview", () => {
  const routes = (percent: number, exhausted = false) => ({
    "GET /v1/me": me(),
    [`GET /v1/workspaces/${WS}/usage`]: { workspace: usageSummary({ percentUsed: percent, activeMinutes: 1260, exhausted }), seats: [] },
    [`GET /v1/workspaces/${WS}/seats`]: { seats: [seat(), seat({ id: "s2", status: "invited" }), seat({ id: "s3", status: "suspended" })] },
  });

  it("shows seats used and the 90% warning", async () => {
    renderConsole({ fetch: mockFetch(routes(92)).fetch });
    expect(await screen.findByText("1 active, 1 invited, 1 suspended")).toBeInTheDocument();
    expect(screen.getByRole("progressbar", { name: "Active hours used" })).toHaveAttribute("value", "92");
    expect(screen.getByText(/90% of included hours used/)).toBeInTheDocument();
  });

  it("shows the 50% warning and hides margin for non-internal admins", async () => {
    renderConsole({ fetch: mockFetch(routes(55)).fetch });
    expect(await screen.findByText(/50% of included hours used/)).toBeInTheDocument();
    expect(screen.queryByText(/Gross margin/)).not.toBeInTheDocument();
  });

  it("shows the margin indicator for internal admins", async () => {
    renderConsole({ fetch: mockFetch(routes(10)).fetch, internal: true });
    expect(await screen.findByRole("heading", { name: /Gross margin/ })).toBeInTheDocument();
    expect(screen.getByText(/Meets the 60% launch target/)).toBeInTheDocument();
  });

  it("shows an error state with retry", async () => {
    const r = routes(10);
    let fail = true;
    r[`GET /v1/workspaces/${WS}/usage`] = (() => (fail ? { status: 500, json: { error: { code: "internal", message: "boom" } } } : { json: { workspace: usageSummary(), seats: [] } })) as never;
    renderConsole({ fetch: mockFetch(r).fetch });
    expect(await screen.findByRole("alert")).toHaveTextContent("internal error");
    fail = false;
    await userEvent.setup().click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Active hours this period")).toBeInTheDocument();
  });

  it("renders Turkish strings", async () => {
    renderConsole({ fetch: mockFetch(routes(10)).fetch, lang: "tr" });
    expect(await screen.findByRole("heading", { name: "Genel Bakış", level: 1 })).toBeInTheDocument();
  });
});

describe("seats", () => {
  it("invites a seat and reloads the list", async () => {
    let seats = [seat()];
    const m = mockFetch({
      "GET /v1/me": me(),
      [`GET /v1/workspaces/${WS}/seats`]: () => ({ json: { seats } }),
      [`POST /v1/workspaces/${WS}/seats`]: (c: Call) => {
        seats = [...seats, seat({ id: "seat_2", email: (c.body as { email: string }).email, displayName: undefined, status: "invited" })];
        return { status: 201, json: seats[1] };
      },
    });
    window.location.hash = "#/seats";
    renderConsole({ fetch: m.fetch });
    const user = userEvent.setup();
    await screen.findByText("Ann");
    await user.type(screen.getByLabelText("Email address"), "bob@example.com");
    await user.click(screen.getByRole("button", { name: "Send invite" }));
    expect(await screen.findByText("Invitation created for bob@example.com.")).toBeInTheDocument();
    expect(await screen.findByRole("rowheader", { name: "bob@example.com" })).toBeInTheDocument();
    expect(m.calls.find((c: Call) => c.method === "POST")?.body).toEqual({ email: "bob@example.com", role: "member" });
  });

  it("removes a seat only after confirmation", async () => {
    const m = mockFetch({ "GET /v1/me": me(), [`GET /v1/workspaces/${WS}/seats`]: { seats: [seat()] }, [`DELETE /v1/workspaces/${WS}/seats/seat_1`]: () => ({ status: 204 }) });
    window.location.hash = "#/seats";
    renderConsole({ fetch: m.fetch });
    const user = userEvent.setup();
    await screen.findByText("Ann"); await user.click(screen.getByRole("button", { name: /Remove\s+ann@example.com/ }));
    expect(m.calls.some((c: Call) => c.method === "DELETE")).toBe(false);
    await user.click(screen.getByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(m.calls.some((c: Call) => c.method === "DELETE")).toBe(true));
  });

  it("locks owner seats for plain admins and surfaces server errors", async () => {
    const m = mockFetch({
      "GET /v1/me": me("admin"),
      [`GET /v1/workspaces/${WS}/seats`]: { seats: [seat({ id: "o", role: "owner", email: "own@example.com" }), seat()] },
      [`PATCH /v1/workspaces/${WS}/seats/seat_1`]: () => ({ status: 409, json: { error: { code: "bad_request", message: "A workspace must keep at least one active owner." } } }),
    });
    window.location.hash = "#/seats";
    renderConsole({ fetch: m.fetch });
    const user = userEvent.setup();
    await screen.findByText("own@example.com");
    expect(screen.getByLabelText("Role: own@example.com")).toBeDisabled();
    await user.click(screen.getByRole("button", { name: /Suspend/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent("at least one active owner");
  });
});

describe("policy", () => {
  const routes = (put?: (body: unknown) => unknown) => ({
    "GET /v1/me": me(),
    [`GET /v1/workspaces/${WS}/policy`]: policy(),
    [`PUT /v1/workspaces/${WS}/policy`]: (c: Call) => (put?.(c.body), { json: policy() }),
  });

  it("adds and validates bundle IDs, then saves the policy", async () => {
    let saved: unknown;
    const m = mockFetch(routes((b) => (saved = b)));
    window.location.hash = "#/policy";
    renderConsole({ fetch: m.fetch });
    const user = userEvent.setup();
    await screen.findByRole("heading", { name: "Allowlist" }, { timeout: 2000 }).catch(() => undefined);
    const allow = (await screen.findByText("Allowlist")).closest("fieldset")!;
    await user.type(within(allow).getByLabelText("Bundle identifier"), "bad id!");
    await user.click(within(allow).getByRole("button", { name: "Add" }));
    expect(within(allow).getByRole("alert")).toHaveTextContent("valid bundle identifier");
    await user.clear(within(allow).getByLabelText("Bundle identifier"));
    await user.type(within(allow).getByLabelText("Bundle identifier"), "com.apple.mail{Enter}");
    expect(within(allow).getByText("com.apple.mail")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    expect(await screen.findByText("Changes saved.")).toBeInTheDocument();
    expect((saved as { appAllowlist: string[] }).appAllowlist).toEqual(["com.apple.mail"]);
    expect(saved).not.toHaveProperty("workspaceId");
  });

  it("blocks saving a confirmation override weaker than the default", async () => {
    const m = mockFetch(routes());
    window.location.hash = "#/policy";
    renderConsole({ fetch: m.fetch });
    const user = userEvent.setup();
    await screen.findByLabelText("Default confirmation");
    await user.selectOptions(screen.getByLabelText("Default confirmation"), "explicit");
    await user.click(screen.getByRole("button", { name: "Add override" }));
    await user.selectOptions(screen.getByLabelText(/^Mode/), "countdown");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    expect(await screen.findByText(/weaker than the default/)).toBeInTheDocument();
    expect(m.calls.some((c: Call) => c.method === "PUT")).toBe(false);
    await user.selectOptions(screen.getByLabelText(/^Mode/), "explicit");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    expect(await screen.findByText("Changes saved.")).toBeInTheDocument();
    const put = m.calls.find((c: Call) => c.method === "PUT")!.body as { confirmation: { overrides: unknown[] } };
    expect(put.confirmation.overrides).toHaveLength(1);
  });

  it("rejects an app on both lists", async () => {
    const m = mockFetch(routes());
    window.location.hash = "#/policy";
    renderConsole({ fetch: m.fetch });
    const user = userEvent.setup();
    const allow = (await screen.findByText("Allowlist")).closest("fieldset")!;
    await user.type(within(allow).getByLabelText("Bundle identifier"), "com.agilebits.onepassword7{Enter}");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    expect(await screen.findByText(/on both lists/)).toBeInTheDocument();
    expect(m.calls.some((c: Call) => c.method === "PUT")).toBe(false);
  });
});

describe("models", () => {
  it("shows the residency badge and saves the model config", async () => {
    const m = mockFetch({ "GET /v1/me": me(), [`GET /v1/workspaces/${WS}`]: workspace(), "GET /v1/providers": providers, [`PATCH /v1/workspaces/${WS}`]: (c: Call) => ({ json: workspace({ modelConfig: (c.body as { modelConfig: unknown }).modelConfig }) }) });
    window.location.hash = "#/models";
    renderConsole({ fetch: m.fetch });
    const user = userEvent.setup();
    expect(await screen.findByText(/Processed in region EU/)).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText("Hosting", { selector: "#m-planner-hosting" }), "on_prem");
    expect(screen.getByText(/Residency not verified|Processed in region EU/)).toBeInTheDocument();
    await user.type(screen.getByLabelText("Endpoint URL"), "https://models.internal/v1");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    expect(await screen.findByText("Changes saved.")).toBeInTheDocument();
    const body = m.calls.find((c: Call) => c.method === "PATCH")!.body as { modelConfig: { planner: { hosting: string; endpoint: string } } };
    expect(body.modelConfig.planner).toMatchObject({ hosting: "on_prem", endpoint: "https://models.internal/v1" });
  });

  it("shows the gateway's residency violation message", async () => {
    const m = mockFetch({
      "GET /v1/me": me(),
      [`GET /v1/workspaces/${WS}`]: workspace(),
      "GET /v1/providers": providers,
      [`PATCH /v1/workspaces/${WS}`]: () => ({ status: 400, json: { error: { code: "bad_request", message: "Data residency violation for region eu: planner" } } }),
    });
    window.location.hash = "#/models";
    renderConsole({ fetch: m.fetch });
    const user = userEvent.setup();
    await screen.findByText(/Processed in region EU/);
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Data residency violation");
  });

  it("flags unverified residency", async () => {
    const m = mockFetch({ "GET /v1/me": me(), [`GET /v1/workspaces/${WS}`]: workspace({ modelConfig: { planner: ref({ region: "us" }), guard: ref(), voice: ref() } }), "GET /v1/providers": providers });
    window.location.hash = "#/models";
    renderConsole({ fetch: m.fetch });
    expect(await screen.findByText(/Residency not verified for EU/)).toBeInTheDocument();
  });
});

describe("usage, audit and recipes", () => {
  it("renders usage by user and by day", async () => {
    const ended = { id: "a1", workspaceId: WS, at: Date.UTC(2026, 11, 3, 10), kind: "session.ended", actor: "system", summary: "session ended", metadata: { actionCount: 4 } };
    const m = mockFetch({
      "GET /v1/me": me(),
      [`GET /v1/workspaces/${WS}/usage`]: { workspace: usageSummary(), seats: [usageSummary({ seatId: "u2", activeMinutes: 61.5, percentUsed: 3 })] },
      [`GET /v1/workspaces/${WS}/seats`]: { seats: [seat()] },
      [`GET /v1/workspaces/${WS}/audit`]: { records: [ended] },
    });
    window.location.hash = "#/usage";
    renderConsole({ fetch: m.fetch });
    expect(await screen.findByRole("rowheader", { name: "Ann" })).toBeInTheDocument();
    expect(screen.getByText("61.5")).toBeInTheDocument();
    expect(screen.getByRole("rowheader", { name: "2026-12-03" })).toBeInTheDocument();
    expect(m.calls.find((c: Call) => c.path.endsWith("/audit"))?.search).toContain("kind=session.ended");
  });

  it("searches loaded audit records, filters server-side and exports", async () => {
    const rec = (id: string, summary: string) => ({ id, workspaceId: WS, at: Date.UTC(2026, 11, 3, 10), kind: "seat.changed", actor: "admin", summary, metadata: {} });
    URL.createObjectURL = () => "blob:x";
    URL.revokeObjectURL = () => undefined;
    const m = mockFetch({
      "GET /v1/me": me(),
      [`GET /v1/workspaces/${WS}/audit`]: { records: [rec("1", "seat invited"), rec("2", "policy tweak")] },
      [`GET /v1/workspaces/${WS}/audit/export`]: () => ({ text: "id\n1\n", headers: { "content-disposition": 'attachment; filename="audit.csv"' } }),
      "GET /v1/me/sessions": { sessions: [{ sessionId: "s1", workspaceId: WS, userId: "u1", startedAt: 1, activeMinutes: 1, title: "Fix invoice", actionCount: 2, outcome: "completed" }] },
      "DELETE /v1/me/sessions/s1": () => ({ status: 204 }),
    });
    window.location.hash = "#/audit";
    renderConsole({ fetch: m.fetch });
    const user = userEvent.setup();
    expect(await screen.findByText("seat invited")).toBeInTheDocument();
    await user.type(screen.getByLabelText("Search the loaded records"), "policy");
    expect(screen.queryByText("seat invited")).not.toBeInTheDocument();
    expect(screen.getByText("policy tweak")).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText("Event type"), "seat.changed");
    await user.click(screen.getByRole("button", { name: "Apply filters" }));
    await waitFor(() => expect(m.calls.filter((c: Call) => c.path.endsWith("/audit") && c.search.includes("kind=seat.changed")).length).toBe(1));
    await user.click(screen.getByRole("button", { name: "Export CSV" }));
    expect(await screen.findByText("Export downloaded.")).toBeInTheDocument();
    expect(m.calls.find((c: Call) => c.path.endsWith("/export"))?.search).toContain("format=csv");
    await user.click(await screen.findByRole("button", { name: "Delete session Fix invoice" }));
    expect(await screen.findByText("History deleted.")).toBeInTheDocument();
  });

  it("lists shared recipes, validates and imports JSON", async () => {
    const summary = { id: "r1", name: "Weekly report", params: [{ name: "week", type: "string", required: true }], updatedAt: Date.UTC(2026, 11, 1), stepCount: 3 };
    const m = mockFetch({
      "GET /v1/me": me(),
      "GET /v1/me/recipes": { recipes: [summary] },
      "POST /v1/me/recipes": () => ({ status: 201, json: { recipe: summary, warnings: [] } }),
    });
    window.location.hash = "#/recipes";
    renderConsole({ fetch: m.fetch });
    const user = userEvent.setup();
    expect(await screen.findByText("Weekly report")).toBeInTheDocument();
    expect(screen.getByText("week")).toBeInTheDocument();
    await user.click(screen.getByLabelText("Recipe JSON"));
    await user.paste("{not json");
    await user.click(screen.getByRole("button", { name: "Import recipe" }));
    expect(screen.getByRole("alert")).toHaveTextContent("not valid JSON");
    await user.clear(screen.getByLabelText("Recipe JSON"));
    await user.click(screen.getByLabelText("Recipe JSON"));
    await user.paste('{"a":1}');
    await user.click(screen.getByRole("button", { name: "Import recipe" }));
    expect(await screen.findByText("Recipe imported.")).toBeInTheDocument();
    expect(m.calls.find((c: Call) => c.method === "POST")?.body).toEqual({ recipe: '{"a":1}', scope: "shared" });
  });
});
