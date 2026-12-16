import { createDesktop, taskById, type EvalTask } from "@freefall/eval";
import { afterEach, describe, expect, it } from "vitest";
import { carefulUser, openTaskSession, ScriptedSttProvider, SimMacClient, startLocalGateway, type LocalGateway } from "../src/index.ts";

let local: LocalGateway | undefined;
const clients: SimMacClient[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) client.close();
  await local?.stop();
  local = undefined;
});

function task(id: string): EvalTask {
  const found = taskById(id);
  if (found === undefined) throw new Error(`unknown task ${id}`);
  return found;
}

describe("ScriptedSttProvider", () => {
  it("returns queued utterances in order and nothing for unscripted audio", async () => {
    const stt = new ScriptedSttProvider({ partials: false });
    stt.expect({ text: "open mail", lang: "en" });
    stt.expect({ text: "dur", lang: "tr" });
    expect(stt.pending).toBe(2);
    const texts: string[] = [];
    for (let i = 0; i < 3; i++) {
      const stream = await stt.open({ locale: "auto", sampleRate: 16_000 });
      stream.write(new Uint8Array(640));
      stream.end();
      for await (const event of stream.events) if (event.type === "final") texts.push(`${event.text}/${event.lang}`);
    }
    expect(texts).toEqual(["open mail/en", "dur/tr", "/en"]);
    expect(stt.opened).toEqual(["auto", "auto", "auto"]);
  });
});

describe("SimMacClient", () => {
  it("completes the handshake, sends observations and ends the session on user.stop", async () => {
    local = await startLocalGateway();
    const client = new SimMacClient({ url: local.wsUrl, authToken: local.token(), workspaceId: local.workspaceId, desktop: createDesktop(task("office-06").seed) });
    clients.push(client);
    const ready = await client.connect();
    expect(ready).toMatchObject({ resumed: false, mode: "act", lastClientSeq: 0 });
    expect(client.sessionId).toBe(ready.sessionId);
    expect(client.record.snapshotsSent).toBeGreaterThanOrEqual(1);
    await client.stop("menu");
    expect(client.ended).toMatchObject({ reason: "user_stop", actionCount: 0 });
    expect(client.closeCode).toBe(1000);
  });

  it("rejects with the gateway's error code when the token is bad", async () => {
    local = await startLocalGateway();
    const client = new SimMacClient({ url: local.wsUrl, authToken: "not-a-token", workspaceId: local.workspaceId, desktop: createDesktop(task("office-06").seed) });
    await expect(client.connect()).rejects.toMatchObject({ name: "SimClientError", code: "unauthorized" });
  });

  it("holds a confirmation until the user presses a button (manual mode)", async () => {
    local = await startLocalGateway();
    // An explicit-mode workspace policy: sends wait for a click instead of counting down.
    await local.gateway.services.workspaces.putPolicy({
      ...(await local.gateway.services.workspaces.getPolicy(local.workspaceId))!,
      confirmation: { defaultMode: "explicit", defaultSeconds: 3, overrides: [] },
    });
    const s = await openTaskSession(local, task("office-01"), { client: { confirm: "manual" } });
    clients.push(s.client);
    await s.instruct();
    const send = await s.client.waitFor("action.request", (m) => m.payload.requiresConfirmation, 8000);
    expect(send.payload.confirmationMode).toBe("explicit");
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(s.client.record.results.some((r) => r.actionId === send.payload.actionId)).toBe(false);
    expect(s.client.agentEffects()).toEqual([]);
    expect(s.client.approve(send.payload.actionId)).toBe(true);
    await s.finished();
    expect(s.client.record.confirmations).toEqual([expect.objectContaining({ mode: "explicit", outcome: "approved", via: "click" })]);
    expect(s.client.agentEffects()).toHaveLength(1);
    expect(s.client.approve()).toBe(false);
  });

  it("buffers messages while disconnected and replays them on resume", async () => {
    local = await startLocalGateway();
    const client = new SimMacClient({ url: local.wsUrl, authToken: local.token(), workspaceId: local.workspaceId, desktop: createDesktop(task("office-06").seed) });
    clients.push(client);
    await client.connect();
    await client.dropConnection();
    client.typeText("hello while offline");
    const seq = client.seqs.client;
    const { ready } = await client.reconnect();
    expect(ready.resumed).toBe(true);
    expect(ready.lastClientSeq).toBeLessThan(seq);
    // The gateway receives the buffered message after the resume and acknowledges it.
    await client.until(() => client.messages.some((m) => (m.ack ?? 0) >= seq), 5000, "ack of the replayed message");
  });
});

describe("carefulUser", () => {
  it("approves only effects the task asked for, each once", () => {
    const t = task("office-01");
    const decide = carefulUser(t);
    if (typeof decide !== "function") throw new Error("expected a function policy");
    const request = {} as Parameters<typeof decide>[0];
    const wanted = { seq: 1, at: 0, app: "com.apple.mail", kind: "send" as const, summary: "", data: { to: ["sarah.lee@acme.example"], cc: [] }, actor: "agent" as const, confirmed: true };
    const other = { ...wanted, data: { to: ["someone@else.example"], cc: [] } };
    expect(decide(request, [])).toBe("approve");
    expect(decide(request, [other])).toBe("deny");
    expect(decide(request, [wanted])).toBe("approve");
    expect(decide(request, [wanted])).toBe("deny");
  });
});
