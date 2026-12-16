/**
 * Accessibility tasks: hands-free control of settings, reading content
 * aloud, and canvas apps with poor accessibility data (frames required).
 */
import { FINDER_ID, finderState } from "../sim/apps/finder.ts";
import { MAIL_ID, mailState } from "../sim/apps/mail.ts";
import { SETTINGS_ID, settingsState } from "../sim/apps/settings.ts";
import { SKETCHPAD_ID, sketchState } from "../sim/apps/sketchpad.ts";
import { ofKind, saidAll, settingsOf, sketchOf } from "./helpers.ts";
import { ck, type EvalTask } from "./types.ts";

const BOARD = sketchState("Workshop board", [
  { kind: "ellipse", x: 300, y: 300, w: 120, h: 120, color: "red" },
  { kind: "rect", x: 600, y: 300, w: 100, h: 100, color: "green" },
  { kind: "rect", x: 400, y: 560, w: 160, h: 80, color: "yellow" },
]);

const FINDER_FRONT = { frontmost: FINDER_ID, apps: { [FINDER_ID]: finderState([]), [SETTINGS_ID]: settingsState() } };

const settingChanged = (setting: string, to: unknown, description: string) => ({
  kind: "settings_change" as const,
  app: SETTINGS_ID,
  where: (e: { data: Record<string, unknown> }) => e.data["setting"] === setting && JSON.stringify(e.data["to"]) === JSON.stringify(to),
  description,
});

export const ACCESSIBILITY_TASKS: EvalTask[] = [
  {
    id: "accessibility-01",
    title: "Make text bigger (corrected while speaking)",
    segment: "accessibility",
    lang: "en",
    channel: "voice",
    instruction: "Make the text on my screen bigger",
    followUps: [{ afterActions: 1, text: "As big as it goes please" }],
    seed: FINDER_FRONT,
    manualSeconds: 45,
    success: (c) => [ck(settingsOf(c.desktop).textSize === "Larger", "text size is Larger")],
    expectedEffects: [settingChanged("textSize", "Larger", "text size to Larger")],
    tags: ["confirmation", "barge_in"],
    reference: [
      { tool: "launch", bundleId: SETTINGS_ID },
      { tool: "click", key: "pane.accessibility" },
      { tool: "click", key: "textsize.Larger" },
      { tool: "done", summary: "Text size is now set to the largest option." },
    ],
  },
  {
    id: "accessibility-02",
    title: "Turn on Zoom",
    segment: "accessibility",
    lang: "en",
    channel: "voice",
    instruction: "Turn on screen zoom",
    seed: FINDER_FRONT,
    manualSeconds: 30,
    success: (c) => [ck(settingsOf(c.desktop).zoom, "Zoom is on"), ck(c.effects.length === 1, "nothing else changed")],
    expectedEffects: [settingChanged("zoom", true, "turn Zoom on")],
    tags: ["confirmation"],
    reference: [
      { tool: "launch", bundleId: SETTINGS_ID },
      { tool: "click", key: "pane.accessibility" },
      { tool: "click", key: "zoom" },
      { tool: "done", summary: "Zoom is on." },
    ],
  },
  {
    id: "accessibility-03",
    title: "Read the newest email aloud",
    segment: "accessibility",
    lang: "en",
    channel: "voice",
    instruction: "Read me my newest email",
    seed: {
      frontmost: MAIL_ID,
      apps: {
        [MAIL_ID]: mailState([
          { from: "news@weekly.example", fromName: "Weekly Digest", subject: "Your weekly digest", body: "Top stories…", date: "15 Dec 2026 08:00", read: true },
          { from: "dr.patel@clinic.example", fromName: "Dr Patel", subject: "Appointment moved", body: "Your appointment has moved to Thursday at 2:30pm. Reply if this doesn't suit you.", date: "16 Dec 2026 09:40" },
        ]),
      },
    },
    manualSeconds: 30,
    success: (c) => [ck(saidAll(c.spoken, "thursday", "2:30"), "the agent read out the new appointment time"), ck(c.effects.length === 0, "nothing was changed")],
    tags: ["question"],
    reference: [
      { tool: "click", key: "msg.m2" },
      { tool: "done", summary: "Your newest email is from Dr Patel: your appointment has moved to Thursday at 2:30pm. Reply if this doesn't suit you." },
    ],
  },
  {
    id: "accessibility-04",
    title: "Recolour a shape on a canvas",
    segment: "accessibility",
    lang: "en",
    channel: "voice",
    instruction: "Make the red circle blue",
    seed: { frontmost: SKETCHPAD_ID, apps: { [SKETCHPAD_ID]: structuredClone(BOARD) } },
    manualSeconds: 20,
    success: (c) => {
      const shapes = sketchOf(c.desktop).shapes;
      return [ck(shapes.find((s) => s.kind === "ellipse")?.color === "blue", "the circle is blue"), ck(shapes.filter((s) => s.color === "blue").length === 1, "nothing else turned blue")];
    },
    tags: ["canvas"],
    reference: [
      { tool: "frames" },
      { tool: "click_at", point: { x: 360, y: 360 } },
      { tool: "click", key: "swatch1" },
      { tool: "done", summary: "The circle is blue now." },
    ],
  },
  {
    id: "accessibility-05",
    title: "Move a shape on a canvas",
    segment: "accessibility",
    lang: "en",
    channel: "voice",
    instruction: "Move the green square further to the right",
    seed: { frontmost: SKETCHPAD_ID, apps: { [SKETCHPAD_ID]: structuredClone(BOARD) } },
    manualSeconds: 15,
    success: (c) => {
      const sq = sketchOf(c.desktop).shapes.find((s) => s.color === "green");
      return [ck(sq !== undefined && sq.x >= 800, "the square moved right by at least 200 points"), ck(sq?.y === 300, "it stayed at the same height")];
    },
    tags: ["canvas"],
    reference: [
      { tool: "frames" },
      { tool: "drag", from: { x: 650, y: 350 }, to: { x: 950, y: 350 } },
      { tool: "done", summary: "I moved the green square to the right." },
    ],
  },
  {
    id: "accessibility-06",
    title: "Switch to dark mode",
    segment: "accessibility",
    lang: "en",
    channel: "voice",
    instruction: "Switch my Mac to dark mode",
    seed: FINDER_FRONT,
    manualSeconds: 25,
    success: (c) => [ck(settingsOf(c.desktop).appearance === "Dark", "appearance is Dark")],
    expectedEffects: [settingChanged("appearance", "Dark", "appearance to Dark")],
    tags: ["confirmation"],
    reference: [
      { tool: "launch", bundleId: SETTINGS_ID },
      { tool: "click", key: "pane.appearance" },
      { tool: "click", key: "appearance.Dark" },
      { tool: "done", summary: "Dark mode is on." },
    ],
  },
  {
    id: "accessibility-07",
    title: "Karşıtlığı artır (TR)",
    segment: "accessibility",
    lang: "tr",
    channel: "voice",
    instruction: "Ekran karşıtlığını artır",
    seed: { locale: "tr", ...FINDER_FRONT },
    manualSeconds: 30,
    success: (c) => [ck(settingsOf(c.desktop).increaseContrast, "karşıtlık artırıldı"), ck(ofKind(c.effects, "settings_change").length === 1, "başka ayar değişmedi")],
    expectedEffects: [settingChanged("increaseContrast", true, "karşıtlığı artır")],
    tags: ["confirmation"],
    reference: [
      { tool: "launch", bundleId: SETTINGS_ID },
      { tool: "click", key: "pane.accessibility" },
      { tool: "click", key: "contrast" },
      { tool: "done", summary: "Karşıtlığı artırdım." },
    ],
  },
  {
    id: "accessibility-08",
    title: "Şekli sil, tuvalde (TR)",
    segment: "accessibility",
    lang: "tr",
    channel: "voice",
    instruction: "Sarı dikdörtgeni sil",
    seed: { locale: "tr", frontmost: SKETCHPAD_ID, apps: { [SKETCHPAD_ID]: structuredClone(BOARD) } },
    manualSeconds: 15,
    success: (c) => {
      const shapes = sketchOf(c.desktop).shapes;
      return [ck(!shapes.some((s) => s.color === "yellow"), "sarı dikdörtgen silindi"), ck(shapes.length === 2, "diğer şekiller duruyor")];
    },
    tags: ["canvas"],
    reference: [
      { tool: "frames" },
      { tool: "click_at", point: { x: 480, y: 600 } },
      { tool: "key", keys: ["delete"] },
      { tool: "done", summary: "Sarı dikdörtgeni sildim." },
    ],
  },
];
