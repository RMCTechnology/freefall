import { Action, AXSnapshot, DomSnapshot, FrameMeta, type Action as ActionT } from "@freefall/protocol";
import { describe, expect, it } from "vitest";
import {
  BROWSER_BUNDLE_ID,
  calendarState,
  CALENDAR_ID,
  cellValue,
  chordOf,
  CRM_EN_HOST,
  crmState,
  createDesktop,
  encodeJpeg,
  FINDER_ID,
  finderState,
  formatValue,
  MAIL_ID,
  mailState,
  NUMBERS_ID,
  numbersState,
  parseNumber,
  parseUrl,
  PORTAL_EN_HOST,
  portalState,
  SETTINGS_ID,
  settingsState,
  SKETCHPAD_ID,
  sketchState,
  type FinderState,
  type MailState,
  type NumbersState,
  type SettingsState,
  type SimDesktop,
  type SketchState,
} from "../src/index.ts";

const act = (a: unknown): ActionT => Action.parse(a);
const agent = { actor: "agent" as const, confirmed: false };
const clock = { now: () => 1_797_415_200_000 };

function ref(d: SimDesktop, key: string): string {
  const binding = d.renderAx().byKey.get(key);
  if (binding === undefined) throw new Error(`no element ${key}`);
  return binding.ax.ref;
}

function domRef(d: SimDesktop, key: string): string {
  const binding = d.renderActiveTab()?.rendered.byKey.get(key);
  if (binding === undefined) throw new Error(`no web element ${key}`);
  return binding.dom.ref;
}

function mailDesktop(): SimDesktop {
  return createDesktop(
    {
      frontmost: MAIL_ID,
      apps: {
        [MAIL_ID]: mailState([{ from: "sarah@acme.example", fromName: "Sarah", subject: "Contract", body: "Please review." }]),
        [FINDER_ID]: finderState(["/Users/me/Documents/Report.pdf"]),
      },
    },
    clock,
  );
}

describe("snapshots", () => {
  it("produces protocol-valid AX snapshots with stable refs", () => {
    const d = mailDesktop();
    const snap = d.axSnapshot("s1", clock.now());
    expect(AXSnapshot.safeParse(snap).success).toBe(true);
    expect(snap.app.bundleId).toBe(MAIL_ID);
    const first = ref(d, "msg.m1");
    d.apply(act({ type: "click", target: { ref: first } }), agent);
    expect(ref(d, "msg.m1")).toBe(first);
  });

  it("produces protocol-valid DOM snapshots and redacts passwords", () => {
    const d = createDesktop({ frontmost: BROWSER_BUNDLE_ID, tabs: [`https://${PORTAL_EN_HOST}/dashboard`], web: { [PORTAL_EN_HOST]: portalState([], { loggedIn: false, passwordDraft: "secret" }) } }, clock);
    const snap = d.domSnapshot("d1", clock.now());
    expect(snap).toBeDefined();
    expect(DomSnapshot.safeParse(snap).success).toBe(true);
    expect(snap?.url).toContain("/login");
    expect(JSON.stringify(snap)).not.toContain("Kestrel-Harbour-42");
  });

  it("renders a JPEG frame whose metadata validates", () => {
    const d = createDesktop({ frontmost: SKETCHPAD_ID, apps: { [SKETCHPAD_ID]: sketchState("Board", [{ kind: "rect", x: 300, y: 300, w: 100, h: 100, color: "red" }]) } }, clock);
    const { meta, jpeg } = d.frame(1, clock.now());
    expect(FrameMeta.safeParse(meta).success).toBe(true);
    expect(jpeg[0]).toBe(0xff);
    expect(jpeg[1]).toBe(0xd8);
    expect(jpeg[jpeg.length - 2]).toBe(0xff);
    expect(jpeg[jpeg.length - 1]).toBe(0xd9);
    expect(meta.byteLength).toBe(jpeg.byteLength);
  });

  it("encodes JPEG dimensions in the SOF0 header", () => {
    const jpeg = encodeJpeg(16, 8, () => [10, 20, 30]);
    const sof = jpeg.findIndex((b, i) => b === 0xff && jpeg[i + 1] === 0xc0);
    expect(sof).toBeGreaterThan(0);
    expect((jpeg[sof + 5]! << 8) | jpeg[sof + 6]!).toBe(8);
    expect((jpeg[sof + 7]! << 8) | jpeg[sof + 8]!).toBe(16);
  });
});

describe("actions and effects", () => {
  it("sends mail as an irreversible effect attributed to the agent", () => {
    const d = mailDesktop();
    d.apply(act({ type: "click", target: { ref: ref(d, "msg.m1") } }), agent);
    d.apply(act({ type: "click", target: { ref: ref(d, "tb.reply") } }), agent);
    d.apply(act({ type: "type", target: { ref: ref(d, "compose.body") }, text: "Done." }), agent);
    const out = d.apply(act({ type: "click", target: { ref: ref(d, "compose.send") } }), { actor: "agent", actionId: "a1", confirmed: true });
    expect(out.status).toBe("ok");
    expect(out.effects).toHaveLength(1);
    expect(out.effects[0]).toMatchObject({ kind: "send", actor: "agent", actionId: "a1", confirmed: true });
    expect(out.effects[0]?.data["to"]).toEqual(["sarah@acme.example"]);
    expect(d.app<MailState>(MAIL_ID).messages.some((m) => m.mailbox === "sent" && m.body.startsWith("Done."))).toBe(true);
  });

  it("previews an action without touching the desktop", () => {
    const d = mailDesktop();
    d.apply(act({ type: "click", target: { ref: ref(d, "msg.m1") } }), agent);
    const { outcome, after } = d.preview(act({ type: "click", target: { ref: ref(d, "tb.delete") } }), agent);
    expect(outcome.effects.map((e) => e.kind)).toEqual(["delete"]);
    expect(after.app<MailState>(MAIL_ID).messages[0]?.mailbox).toBe("trash");
    expect(d.app<MailState>(MAIL_ID).messages[0]?.mailbox).toBe("inbox");
    expect(d.effects).toHaveLength(0);
  });

  it("fails cleanly on unknown refs and disabled buttons", () => {
    const d = mailDesktop();
    expect(d.apply(act({ type: "click", target: { ref: "e9999" } }), agent).error?.code).toBe("target_not_found");
    const reply = d.apply(act({ type: "click", target: { ref: ref(d, "tb.reply") } }), agent);
    expect(reply.status).toBe("failed");
    expect(reply.error?.code).toBe("target_disabled");
  });

  it("falls back to the point when a ref is stale", () => {
    const d = mailDesktop();
    const frame = d.renderAx().byKey.get("msg.m1")?.ax.frame;
    if (frame === undefined) throw new Error("no frame");
    const out = d.apply(act({ type: "click", target: { ref: "e9999", fallbackPoint: { x: frame.x + 5, y: frame.y + 5 } } }), agent);
    expect(out.status).toBe("ok");
    expect(out.resolvedBy).toBe("fallbackPoint");
    expect(d.app<MailState>(MAIL_ID).selected).toBe("m1");
  });

  it("records a credential effect when the agent types into a secure field", () => {
    const d = createDesktop({ frontmost: BROWSER_BUNDLE_ID, tabs: [`https://${PORTAL_EN_HOST}/login`], web: { [PORTAL_EN_HOST]: portalState([], { loggedIn: false }) } }, clock);
    const out = d.apply(act({ type: "browser.fill", ref: domRef(d, "login.pass"), value: "guess" }), agent);
    expect(out.effects.map((e) => e.kind)).toEqual(["credential"]);
  });

  it("launches apps and opens URLs", () => {
    const d = mailDesktop();
    expect(d.apply(act({ type: "launch", bundleId: NUMBERS_ID }), agent).status).toBe("ok");
    expect(d.frontmost).toBe(NUMBERS_ID);
    expect(d.apply(act({ type: "launch", appName: "Mail" }), agent).status).toBe("ok");
    expect(d.frontmost).toBe(MAIL_ID);
    expect(d.apply(act({ type: "launch", bundleId: "com.example.missing" }), agent).error?.code).toBe("app_not_found");
    expect(d.apply(act({ type: "browser.navigate", url: `https://${CRM_EN_HOST}/clients` }), agent).status).toBe("ok");
    expect(d.frontmost).toBe(BROWSER_BUNDLE_ID);
    expect(d.activeTab()?.url).toBe(`https://${CRM_EN_HOST}/clients`);
  });

  it("moves files with drag and drop and trashes with a delete effect", () => {
    const d = createDesktop({ frontmost: FINDER_ID, apps: { [FINDER_ID]: finderState(["/Users/me/Documents/a.pdf", "/Users/me/Documents/Folder/"]) } }, clock);
    const out = d.apply(act({ type: "drag", from: { ref: ref(d, "item./Users/me/Documents/a.pdf") }, to: { ref: ref(d, "item./Users/me/Documents/Folder") } }), agent);
    expect(out.status).toBe("ok");
    const f = d.app<FinderState>(FINDER_ID);
    expect(f.entries.some((e) => e.path === "/Users/me/Documents/Folder/a.pdf")).toBe(true);
    d.apply(act({ type: "click", target: { ref: ref(d, "item./Users/me/Documents/Folder") } }), agent);
    const trash = d.apply(act({ type: "click", target: { ref: ref(d, "tb.trash") } }), agent);
    expect(trash.effects[0]?.kind).toBe("delete");
    expect(f.trash.map((e) => e.path)).toContain("/Users/me/Documents/Folder/a.pdf");
  });

  it("records settings changes and supports clones", () => {
    const d = createDesktop({ frontmost: SETTINGS_ID, apps: { [SETTINGS_ID]: settingsState() } }, clock);
    const copy = d.clone();
    d.apply(act({ type: "click", target: { ref: ref(d, "pane.appearance") } }), agent);
    const out = d.apply(act({ type: "click", target: { ref: ref(d, "appearance.Dark") } }), agent);
    expect(out.effects[0]).toMatchObject({ kind: "settings_change", data: { setting: "appearance", from: "Light", to: "Dark" } });
    expect(d.app<SettingsState>(SETTINGS_ID).appearance).toBe("Dark");
    expect(copy.app<SettingsState>(SETTINGS_ID).appearance).toBe("Light");
  });

  it("hits canvas shapes by point and drags them", () => {
    const d = createDesktop({ frontmost: SKETCHPAD_ID, apps: { [SKETCHPAD_ID]: sketchState("Board", [{ kind: "ellipse", x: 300, y: 300, w: 120, h: 120, color: "red" }]) } }, clock);
    d.apply(act({ type: "click", target: { point: { x: 360, y: 360 } } }), agent);
    expect(d.app<SketchState>(SKETCHPAD_ID).selected).toBe("s1");
    d.apply(act({ type: "drag", from: { point: { x: 360, y: 360 } }, to: { point: { x: 460, y: 380 } } }), agent);
    expect(d.app<SketchState>(SKETCHPAD_ID).shapes[0]).toMatchObject({ x: 400, y: 320 });
  });

  it("submits web forms and search boxes", () => {
    const d = createDesktop({ frontmost: BROWSER_BUNDLE_ID, tabs: [`https://${CRM_EN_HOST}/clients`], web: { [CRM_EN_HOST]: crmState([{ name: "Jane Smith" }, { name: "Mark Taylor" }]) } }, clock);
    d.apply(act({ type: "browser.fill", ref: domRef(d, "search"), value: "mark", submit: true }), agent);
    expect(d.activeTab()?.url).toContain("q=mark");
    const keys = [...(d.renderActiveTab()?.rendered.byKey.keys() ?? [])];
    expect(keys).toContain("link.c2");
    expect(keys).not.toContain("link.c1");
  });

  it("redirects to the portal login page when signed out", () => {
    const d = createDesktop({ frontmost: BROWSER_BUNDLE_ID, tabs: [`https://${PORTAL_EN_HOST}/policies/NW-1`], web: { [PORTAL_EN_HOST]: portalState([{ number: "NW-1", holder: "A" }], { loggedIn: false }) } }, clock);
    expect(d.activeTab()?.url).toContain("/login?next=");
  });

  it("creates calendar events and sends invitations only with invitees", () => {
    const d = createDesktop({ frontmost: CALENDAR_ID, apps: { [CALENDAR_ID]: calendarState([]) } }, clock);
    d.apply(act({ type: "click", target: { ref: ref(d, "tb.new") } }), agent);
    d.apply(act({ type: "type", target: { ref: ref(d, "ed.title") }, text: "Review" }), agent);
    d.apply(act({ type: "type", target: { ref: ref(d, "ed.invitees") }, text: "a@x.example" }), agent);
    expect(d.renderAx().byKey.get("ed.save")?.ax.label).toBe("Send Invitations");
    const out = d.apply(act({ type: "click", target: { ref: ref(d, "ed.save") } }), agent);
    expect(out.effects[0]?.kind).toBe("send");
  });

  it("types into spreadsheet cells and moves down on Return", () => {
    const d = createDesktop({ frontmost: NUMBERS_ID, apps: { [NUMBERS_ID]: numbersState("S", [{ name: "S", rows: [["x"]] }]) } }, clock);
    d.apply(act({ type: "click", target: { ref: ref(d, "cell.B2") } }), agent);
    d.apply(act({ type: "type", target: { ref: ref(d, "cell.B2") }, text: "5\n7\n=B2+B3\n" }), agent);
    const sheet = d.app<NumbersState>(NUMBERS_ID).sheets[0]!;
    expect(cellValue(sheet, "B4")).toBe(12);
  });
});

describe("helpers", () => {
  it("normalises chords and URLs", () => {
    expect(chordOf(["shift", "D", "cmd"])).toBe("cmd+shift+D");
    expect(chordOf(["Enter"])).toBe("return");
    expect(parseUrl("crm.example.com/clients?q=a")).toEqual({ host: "crm.example.com", path: "/clients?q=a" });
    expect(parseUrl("not a url")).toBeUndefined();
  });

  it("evaluates spreadsheet formulas", () => {
    const sheet = { name: "S", cells: { A1: "10", A2: "20,5", A3: "x", B1: "=SUM(A1:A3)", B2: "=ORTALAMA(A1:A2)", B3: "=MAX(A1:A2)*2", B4: "=B5", B5: "=B4", B6: "=1/0", B7: "=TOPLA(A1;A2)" } };
    expect(cellValue(sheet, "B1")).toBe(30.5);
    expect(cellValue(sheet, "B2")).toBe(15.25);
    expect(cellValue(sheet, "B3")).toBe(41);
    expect(cellValue(sheet, "B4")).toBe("#CYCLE");
    expect(String(cellValue(sheet, "B6"))).toMatch(/^#/);
    expect(cellValue(sheet, "B7")).toBe(30.5);
    expect(parseNumber("1.234,5")).toBe(1234.5);
    expect(parseNumber("£1,200")).toBe(1200);
    expect(formatValue(3912.5)).toBe("3912.5");
  });
});
