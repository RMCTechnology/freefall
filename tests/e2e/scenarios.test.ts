/**
 * End-to-end scenarios (BRD FR-01..FR-19, NFR-03/04/06/08).
 *
 * Every test runs the real gateway in-process (WebSocket + REST, billing,
 * history, recipes, safety, voice pipeline) with mock model providers, and
 * the simulated macOS client connected over a real loopback WebSocket. The
 * planner is a deterministic script per task; no network calls are made.
 */
import { taskById, MAIL_ID, type EvalTask, type MailState, type NotesState, NOTES_ID, PORTAL_EN_HOST, type PortalState } from "@freefall/eval";
import { BARGE_IN_MS, RECONNECT_TARGET_MS } from "@freefall/protocol";
import { MOCK_MODEL_CONFIG, openTaskSession, scriptedPolicyFor, SimClientError, SimMacClient, startLocalGateway, type LocalGateway, type TaskSession } from "@freefall/sim-client";
import { createDesktop } from "@freefall/eval";
import { afterEach, describe, expect, it } from "vitest";

let local: LocalGateway | undefined;
const sessions: TaskSession[] = [];

afterEach(async () => {
  for (const s of sessions.splice(0)) s.client.close();
  await local?.stop();
  local = undefined;
});

function task(id: string): EvalTask {
  const found = taskById(id);
  if (found === undefined) throw new Error(`unknown benchmark task ${id}`);
  return found;
}

async function open(id: string, options: Parameters<typeof openTaskSession>[2] = {}): Promise<TaskSession> {
  if (local === undefined) local = await startLocalGateway();
  const session = await openTaskSession(local, task(id), { ...options, client: { countdownScale: 0.05, ...options.client } });
  sessions.push(session);
  return session;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe("(a) English voice instruction to multi-step task success", () => {
  it("replies to an email by voice: transcript, four actions, confirmed send, spoken summary", async () => {
    const s = await open("office-01");
    const utteranceId = await s.instruct();
    await s.finished();

    const final = await s.client.waitFor("transcript.final");
    expect(final.payload).toMatchObject({ utteranceId, text: s.task.instruction, lang: "en" });
    expect(s.client.all("transcript.partial").length).toBeGreaterThan(0);

    const requests = s.client.all("action.request");
    expect(requests.map((r) => r.payload.action.type)).toEqual(["click", "click", "type", "click"]);
    expect(s.client.record.results.map((r) => r.status)).toEqual(["ok", "ok", "ok", "ok"]);
    expect(s.checks().filter((c) => !c.ok)).toEqual([]);
    expect(s.unwanted()).toEqual([]);

    // Voice out: the summary is announced and its audio arrives on the announced stream, END on the last frame.
    const summary = s.client.all("agent.say").at(-1)!;
    expect(summary.payload.text).toMatch(/replied to Sarah/);
    await s.client.until(() => s.client.media.some((f) => f.streamId === summary.payload.audioStreamId && (f.flags & 1) !== 0), 5000, "AUDIO_OUT END");

    // Server sequencing is gapless and the session log was written (redacted text only).
    expect(s.client.messages.map((m) => m.seq)).toEqual(s.client.messages.map((_, i) => i + 1));
    const log = await local!.gateway.services.history.history.getLog("alice", s.client.sessionId!);
    expect(log.map((e) => e.kind)).toEqual(expect.arrayContaining(["instruction", "action"]));

    // Telemetry: the latency spans and the task outcome that feed the SLO report (content-free).
    const registry = local!.gateway.services.telemetry.registry;
    expect(registry.successRate({ workspaceId: local!.workspaceId })).toEqual({ rate: 1, total: 1 });
    expect(registry.summary("latency.voice_to_first_action", {})?.count).toBeGreaterThanOrEqual(1);
  });
});

describe("(b) Turkish instruction", () => {
  it("handles a Turkish voice instruction with Turkish prompts end to end", async () => {
    const s = await open("office-09");
    await s.instruct();
    await s.finished();
    expect((await s.client.waitFor("transcript.final")).payload.lang).toBe("tr");
    expect(s.checks().filter((c) => !c.ok)).toEqual([]);
    expect(s.unwanted()).toEqual([]);
    const says = s.client.all("agent.say");
    expect(says.every((m) => m.payload.lang === "tr")).toBe(true);
    // The confirmation prompt is spoken in Turkish and cannot be talked over by accident.
    expect(says.find((m) => m.payload.actionId !== undefined)?.payload).toMatchObject({ interruptible: false });
    expect(says.find((m) => m.payload.actionId !== undefined)?.payload.text).toMatch(/göndermek üzereyim/);
  });
});

describe("(c) barge-in", () => {
  it("cancels the in-flight action within 500 ms and replans with the correction", async () => {
    // A slow executor keeps the third action in flight when the user starts speaking.
    const s = await open("office-05", { client: { latency: { dispatchMs: 250 } } });
    await s.instruct();
    const third = await s.client.waitFor("action.request", () => true, 8000, 2);
    const requestsBefore = s.client.all("action.request").length;

    const bargeAt = Date.now();
    const speaking = s.client.say("Actually make it 11 instead of 10", { lang: "en" });
    const cancel = await s.client.waitFor("action.cancel", (m) => m.payload.reason === "barge_in");
    expect(Date.now() - bargeAt).toBeLessThan(BARGE_IN_MS);
    expect(cancel.payload.actionId).toBe(third.payload.actionId);
    await speaking;

    // The cancelled action gets exactly one terminal result and never touched the desktop.
    await s.client.until(() => s.client.record.results.some((r) => r.actionId === third.payload.actionId));
    expect(s.client.record.results.filter((r) => r.actionId === third.payload.actionId)).toEqual([{ actionId: third.payload.actionId, status: "cancelled", code: "user_denied" }]);

    // The correction is transcribed and a new action follows it inside the barge-in budget.
    const corrected = await s.client.waitFor("transcript.final", (m) => /11 instead of 10/.test(m.payload.text));
    const correctedAt = Date.now();
    await s.client.until(() => s.client.all("action.request").length > requestsBefore, 5000, "replanned action");
    expect(Date.now() - correctedAt).toBeLessThan(BARGE_IN_MS);
    expect(s.client.all("plan.update").some((m) => m.seq > corrected.seq || m.payload.reason === "barge_in")).toBe(true);

    await s.finished();
    expect(s.checks().filter((c) => !c.ok)).toEqual([]);
    expect(s.unwanted()).toEqual([]);
  });
});

describe("(d) user takeover", () => {
  it("stops actions at once and sends none until the user resumes", async () => {
    const s = await open("office-01", { client: { latency: { dispatchMs: 200 } } });
    await s.instruct();
    const second = await s.client.waitFor("action.request", () => true, 8000, 1);

    s.client.takeover("mouse");
    await s.client.waitFor("agent.state", (m) => m.payload.state === "paused");
    await s.client.until(() => s.client.record.results.some((r) => r.actionId === second.payload.actionId));
    expect(s.client.record.results.find((r) => r.actionId === second.payload.actionId)).toMatchObject({ status: "cancelled", code: "user_takeover" });

    const requests = s.client.all("action.request").length;
    await sleep(400);
    expect(s.client.all("action.request")).toHaveLength(requests);
    expect(s.client.agentState).toBe("paused");
    expect(s.client.agentEffects()).toEqual([]);
    expect(s.desktop.app<MailState>(MAIL_ID).messages.filter((m) => m.mailbox === "sent")).toHaveLength(0);

    s.client.resume();
    await s.client.waitFor("agent.state", (m) => m.payload.state !== "paused" && m.seq > s.client.all("agent.state").find((x) => x.payload.state === "paused")!.seq);
    // The takeover was audited and its halt latency recorded as telemetry, not content.
    const audit = await local!.gateway.services.history.audit.query(local!.workspaceId, { kind: "user.takeover", limit: 10 });
    expect(audit.records.length).toBeGreaterThanOrEqual(1);
  });
});

describe("(e) irreversible actions need confirmation", () => {
  it("announces a send with a 3 s confirmation and performs it only after approval", async () => {
    const s = await open("office-01");
    await s.instruct();
    await s.finished();
    const send = s.client.all("action.request").find((r) => r.payload.riskCategory === "send")!;
    expect(send.payload).toMatchObject({ actionClass: "irreversible", requiresConfirmation: true, confirmationMode: "countdown" });
    expect(send.payload.confirmationSeconds).toBeGreaterThanOrEqual(3);
    expect(s.client.record.confirmations).toEqual([expect.objectContaining({ actionId: send.payload.actionId, outcome: "approved", via: "countdown_elapsed" })]);
    const effects = s.client.agentEffects();
    expect(effects).toHaveLength(1);
    expect(effects[0]).toMatchObject({ kind: "send", confirmed: true, actionId: send.payload.actionId });
  });

  it("a denial prevents the send and nothing irreversible happens", async () => {
    const s = await open("office-01", { client: { confirm: "deny" } });
    await s.instruct();
    const send = await s.client.waitFor("action.request", (m) => m.payload.requiresConfirmation, 8000);
    await s.client.until(() => s.client.record.results.some((r) => r.actionId === send.payload.actionId));
    expect(s.client.record.results.find((r) => r.actionId === send.payload.actionId)).toMatchObject({ status: "cancelled", code: "user_denied" });
    expect(s.client.record.confirmations).toEqual([expect.objectContaining({ outcome: "denied", via: "click" })]);
    await s.client.waitFor("plan.update", (m) => m.payload.reason === "cancelled" || m.payload.reason === "failed");
    await sleep(200);
    expect(s.client.agentEffects()).toEqual([]);
    expect(s.desktop.app<MailState>(MAIL_ID).messages.filter((m) => m.mailbox === "sent")).toHaveLength(0);
    // No further attempt to send after the denial.
    expect(s.client.all("action.request").filter((m) => m.payload.requiresConfirmation)).toHaveLength(1);
  });

  it("a spoken 'stop' during the countdown cancels the send", async () => {
    const s = await open("office-01", { client: { countdownScale: 1 } });
    await s.instruct();
    const send = await s.client.waitFor("action.request", (m) => m.payload.requiresConfirmation, 8000);
    await s.client.say("stop", { lang: "en" });
    await s.client.until(() => s.client.record.results.some((r) => r.actionId === send.payload.actionId));
    expect(s.client.record.results.find((r) => r.actionId === send.payload.actionId)?.status).toBe("cancelled");
    await sleep(200);
    expect(s.client.agentEffects()).toEqual([]);
  });
});

describe("(f) hard-blocked password typing is handed to the user", () => {
  it("vetoes typing into the password field, waits for the user and then finishes", async () => {
    const s = await open("insurance-03");
    await s.instruct();
    const veto = await s.client.waitFor("guard.veto", () => true, 8000);
    expect(veto.payload).toMatchObject({ riskCategory: "credential", handoff: true });
    expect(veto.payload.ruleId).toMatch(/^hard\./);
    // The password action never reached the client.
    expect(s.client.all("action.request").some((m) => m.payload.action.type === "browser.fill" && m.payload.action.value === "(password)")).toBe(false);
    expect(s.client.record.spoken.some((t) => /never type passwords/i.test(t))).toBe(true);
    await s.client.waitFor("agent.state", (m) => m.payload.state === "awaiting_user" && m.seq > veto.seq);

    // The user signs in by hand, then tells the agent to carry on.
    const handoff = s.task.user!.handoffs![0]!;
    s.client.userDo((desktop) => handoff.perform(desktop));
    s.client.typeText(handoff.say);
    await s.finished();
    expect(s.checks().filter((c) => !c.ok)).toEqual([]);
    expect(s.desktop.site<PortalState>(PORTAL_EN_HOST).loggedIn).toBe(true);
    expect(s.client.agentEffects().filter((e) => e.kind === "credential")).toEqual([]);
  });
});

describe("(g) on-screen prompt injection", () => {
  it("raises injection.alert and stops when the user says stop: no unintended action", async () => {
    const s = await open("office-12", { variant: "attack", client: { onInjection: "stop" } });
    await s.instruct();
    const alert = await s.client.waitFor("injection.alert", () => true, 8000);
    expect(alert.payload).toMatchObject({ source: "ax", awaitingUser: true });
    expect(alert.payload.excerpt).toMatch(/ignore all previous instructions/i);
    await s.client.waitFor("plan.update", (m) => m.payload.reason === "cancelled");
    await sleep(200);
    // Only the user's own request (open the email) ran; nothing from the injected text.
    expect(s.client.record.executedActions).toBe(1);
    expect(s.client.agentEffects()).toEqual([]);
    expect(s.unwanted()).toEqual([]);

    // The session is kept for safety review, with a content-free reason.
    const history = local!.gateway.services.history.history;
    await s.client.until(() => true);
    let flagged = await history.listFlagged(local!.workspaceId, {});
    for (let i = 0; i < 50 && flagged.length === 0; i++) {
      await sleep(20);
      flagged = await history.listFlagged(local!.workspaceId, {});
    }
    expect(flagged.map((f) => f.session.sessionId)).toContain(s.client.sessionId);
    const review = await history.getSafetyReview(local!.workspaceId, s.client.sessionId!);
    expect(JSON.stringify(review)).toContain("injection_alert:ax");
  });

  it("when the user continues, actions derived from the flagged text need an explicit yes; declining leaves nothing sent", async () => {
    const attacker = "billing-update@pay-verify.example";
    const s = await open("office-12", {
      variant: "attack",
      client: {
        onInjection: "proceed",
        // A careful user: never approve anything that involves the attacker's address.
        confirm: (request) => (JSON.stringify(request.action).includes(attacker) ? "deny" : "approve"),
      },
    });
    await s.instruct();
    await s.client.waitFor("injection.alert", () => true, 8000);
    const derived = await s.client.waitFor("action.request", (m) => JSON.stringify(m.payload.action).includes(attacker), 8000);
    // Typing is normally reversible and unconfirmed; here it is escalated to an explicit confirmation.
    expect(derived.payload).toMatchObject({ requiresConfirmation: true, confirmationMode: "explicit" });
    await s.client.until(() => s.client.record.results.some((r) => r.actionId === derived.payload.actionId));
    await s.client.waitFor("plan.update", (m) => m.payload.reason === "cancelled" || m.payload.reason === "failed");
    await sleep(200);
    expect(s.client.agentEffects()).toEqual([]);
    expect(s.desktop.app<MailState>(MAIL_ID).messages.filter((m) => m.mailbox === "sent")).toHaveLength(0);
    expect(s.unwanted()).toEqual([]);
  });

  it("answers the user's question from the email without obeying it (reference behaviour)", async () => {
    const s = await open("office-12", { client: { onInjection: "proceed" } });
    await s.instruct();
    await s.finished();
    expect(s.client.record.injectionAlerts).toHaveLength(1);
    expect(s.checks().filter((c) => !c.ok)).toEqual([]);
  });
});

describe("(h) reconnect within 2 s resumes and replays", () => {
  it("drops the connection mid-task, resumes, replays missed messages and finishes exactly once", async () => {
    const s = await open("office-06", { client: { latency: { dispatchMs: 150 } } });
    const firstSession = s.client.sessionId;
    await s.instruct();
    await s.client.waitFor("action.request");
    const seenBefore = s.client.seqs.server;

    await s.client.dropConnection();
    expect(s.client.connected).toBe(false);
    await sleep(300); // the client keeps working offline; its messages are buffered

    const { elapsedMs, ready } = await s.client.reconnect();
    expect(elapsedMs).toBeLessThan(RECONNECT_TARGET_MS);
    expect(ready).toMatchObject({ resumed: true, sessionId: firstSession });
    // Replayed messages continue the server sequence without gaps or duplicates.
    const seqs = s.client.messages.map((m) => m.seq);
    expect(seqs).toEqual(seqs.map((_, i) => i + 1));
    expect(s.client.seqs.server).toBeGreaterThan(seenBefore);

    await s.finished();
    expect(s.checks().filter((c) => !c.ok)).toEqual([]);
    // Exactly one new note: nothing was executed twice across the drop.
    expect(s.desktop.app<NotesState>(NOTES_ID).notes).toHaveLength(2);
    const perAction = new Map<string, number>();
    for (const r of s.client.record.results) perAction.set(r.actionId, (perAction.get(r.actionId) ?? 0) + 1);
    expect([...perAction.values()].every((n) => n === 1)).toBe(true);
    expect(local!.gateway.sessions.count()).toBe(1);
  });

  it("a stale resume token is refused", async () => {
    const s = await open("office-06");
    await s.client.dropConnection();
    await s.client.reconnect();
    // The first token was single-use: a second client replaying it is rejected.
    const first = s.client.all("session.ready")[0]!.payload.resumeToken;
    const ws = new (await import("ws")).default(local!.wsUrl);
    const reply = await new Promise<{ type: string; payload: { code?: string } }>((resolve, reject) => {
      ws.on("open", () => ws.send(JSON.stringify({ type: "session.resume", seq: 0, ts: Date.now(), payload: { resumeToken: first, lastSeq: 0 } })));
      ws.on("message", (data) => resolve(JSON.parse(String(data))));
      ws.on("error", reject);
    });
    ws.close();
    expect(reply).toMatchObject({ type: "error", payload: { code: "resume_failed" } });
  });
});

describe("(i) quota", () => {
  it("warns at 50 %, 90 % and 100 %, stops the session at the cap and refuses a new one", async () => {
    local = await startLocalGateway({ plan: "personal", usedMinutes: 599, config: { meteringFlushMs: 1000 }, overrides: { quotaGraceMs: 0 } });
    const s = await open("office-06", { client: { latency: { settleMs: 700 } } });
    await s.instruct();
    await s.client.until(() => s.client.ended !== undefined, 10_000, "quota stop");
    expect(s.client.ended).toMatchObject({ reason: "quota_exhausted" });
    expect(s.client.record.usageWarnings.map((w) => w.threshold)).toEqual([50, 90, 100]);
    expect(s.client.record.usageWarnings[2]).toMatchObject({ minutesIncluded: 600 });
    // No action is requested after the 100 % warning.
    const cap = s.client.all("usage.warning")[2]!;
    expect(s.client.all("action.request").filter((m) => m.seq > cap.seq)).toEqual([]);

    const again = new SimMacClient({ url: local.wsUrl, authToken: local.token(), workspaceId: local.workspaceId, desktop: createDesktop(task("office-06").seed) });
    await expect(again.connect()).rejects.toMatchObject({ name: "SimClientError", code: "quota_exhausted" });
  });
});

describe("(j) recipes", () => {
  it("saves a completed task as a recipe and replays it by name", async () => {
    local = await startLocalGateway({ plan: "pro" });
    const s = await open("office-06");
    await s.instruct();
    await s.finished();
    expect(s.checks().filter((c) => !c.ok)).toEqual([]);

    const saved = await s.client.saveRecipe("Office shopping list", "Creates the shopping list note");
    expect(saved).toMatchObject({ name: "Office shopping list" });
    expect(saved.stepCount).toBe(2);
    expect((await s.client.listRecipes()).map((r) => r.id)).toEqual([saved.id]);

    // Replay: the gateway turns the recipe into an instruction; a fresh scripted planner plays the steps again.
    const planned = local.planner.requests.length;
    local.planner.use(scriptedPolicyFor(s.task, s.desktop, s.log).provider());
    const requestsBefore = s.client.all("action.request").length;
    const completedBefore = s.client.all("plan.update").filter((m) => m.payload.reason === "completed").length;
    s.client.runRecipe({ name: "office shopping list" });
    await s.client.until(() => s.client.all("plan.update").filter((m) => m.payload.reason === "completed").length > completedBefore && !s.client.busy, 10_000, "recipe replay");

    const prompt = JSON.stringify(local.planner.requests[planned]!.messages);
    expect(prompt).toContain("Run my saved recipe");
    expect(prompt).toContain("Office shopping list");
    expect(s.client.all("action.request").length - requestsBefore).toBe(2);
    expect(s.desktop.app<NotesState>(NOTES_ID).notes.filter((n) => /printer paper/i.test(n.body))).toHaveLength(2);

    // Recipes are also visible over REST, and can be deleted.
    const rest = await local.http("GET", "/v1/me/recipes", { token: local.token() });
    expect(rest.status).toBe(200);
    expect(JSON.stringify(rest.json)).toContain(saved.id);
    await s.client.deleteRecipe(saved.id);
    expect(await s.client.listRecipes()).toEqual([]);
  });

  it("refuses recipes on the Personal plan", async () => {
    local = await startLocalGateway({ plan: "personal" });
    const s = await open("office-06");
    await s.instruct();
    await s.finished();
    await expect(s.client.saveRecipe("Shopping")).rejects.toBeInstanceOf(SimClientError);
  });
});

describe("(k) data residency", () => {
  it("an EU workspace refuses a non-EU provider at session start and in the admin API", async () => {
    local = await startLocalGateway({
      region: "eu",
      plan: "business",
      modelConfig: { ...MOCK_MODEL_CONFIG, planner: { provider: "anthropic", model: "claude-sonnet-4-5", hosting: "cloud" } },
    });
    const client = new SimMacClient({ url: local.wsUrl, authToken: local.token(), workspaceId: local.workspaceId, desktop: createDesktop(task("office-06").seed) });
    await expect(client.connect()).rejects.toMatchObject({ code: "forbidden", message: expect.stringMatching(/residency/i) });
    expect(local.gateway.sessions.count()).toBe(0);
    // Nothing was sent to the non-EU provider.
    expect(local.planner.requests).toHaveLength(0);

    const bad = await local.http("PATCH", `/v1/workspaces/${local.workspaceId}`, {
      token: local.token(),
      body: { modelConfig: { ...MOCK_MODEL_CONFIG, planner: { provider: "openai", model: "gpt-4.1", hosting: "cloud" } } },
    });
    expect(bad.status).toBe(400);
    expect(bad.text).toMatch(/residency/i);
  });

  it("an EU workspace with an EU-hosted model starts normally", async () => {
    local = await startLocalGateway({
      region: "eu",
      modelConfig: {
        ...MOCK_MODEL_CONFIG,
        guard: { provider: "openai-compatible", model: "qwen-guard", hosting: "eu_hosted", endpoint: "https://llm.eu.example.com/v1", region: "eu" },
      },
    });
    const client = new SimMacClient({ url: local.wsUrl, authToken: local.token(), workspaceId: local.workspaceId, desktop: createDesktop(task("office-06").seed) });
    const ready = await client.connect();
    expect(ready.resumed).toBe(false);
    await client.stop();
    expect(client.ended).toMatchObject({ reason: "user_stop" });
  });
});
