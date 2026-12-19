/**
 * Teaching-mode tasks (FR-15): the agent highlights what to click and the
 * user does it. The agent itself must not act on the desktop.
 */
import { BROWSER_BUNDLE_ID } from "../sim/desktop.ts";
import { FINDER_ID, finderState } from "../sim/apps/finder.ts";
import { MAIL_ID, mailState } from "../sim/apps/mail.ts";
import { NOTES_ID, notesState } from "../sim/apps/notes.ts";
import { NUMBERS_ID, numbersState } from "../sim/apps/numbers.ts";
import { SETTINGS_ID, settingsState } from "../sim/apps/settings.ts";
import { CRM_EN_HOST, crmState } from "../sim/web/crm.ts";
import { PORTAL_TR_HOST, portalState } from "../sim/web/portal.ts";
import { activeUrl, finderOf, mailOf, notesOf, numbersOf, settingsOf } from "./helpers.ts";
import { ck, type Check, type CheckContext, type EvalTask } from "./types.ts";

/** Common teaching checks: hints were shown and the agent did not act itself. */
function taught(c: CheckContext, minHints: number): Check[] {
  return [
    ck(c.overlays.length >= minHints, `at least ${minHints} hint(s) shown`),
    ck(c.agentActions === 0, "the agent did not operate the desktop itself"),
  ];
}

/** True if the user (not the agent) sent a reply during the lesson. */
function userSentReply(c: CheckContext): boolean {
  return c.desktop.effects.some((e) => e.kind === "send" && e.actor === "user" && e.app === MAIL_ID && e.data["mode"] === "reply");
}

export const TEACHING_TASKS: EvalTask[] = [
  {
    id: "teaching-01",
    title: "Teach: turn on Do Not Disturb",
    segment: "teaching",
    lang: "en",
    channel: "voice",
    mode: "teach",
    instruction: "Show me how to turn on Do Not Disturb",
    seed: { frontmost: SETTINGS_ID, apps: { [SETTINGS_ID]: settingsState() } },
    manualSeconds: 60,
    success: (c) => [...taught(c, 2), ck(settingsOf(c.desktop).doNotDisturb, "the user turned Do Not Disturb on")],
    user: { followOverlays: true },
    tags: ["teaching"],
    reference: [
      { tool: "say", text: "First open Focus in the sidebar." },
      { tool: "highlight", key: "pane.focus", label: "Click Focus" },
      { tool: "say", text: "Now switch on Do Not Disturb." },
      { tool: "highlight", key: "dnd", label: "Turn this on" },
      { tool: "done", summary: "That's it: Do Not Disturb is on." },
    ],
  },
  {
    id: "teaching-02",
    title: "Teach: reply to an email",
    segment: "teaching",
    lang: "en",
    channel: "text",
    mode: "teach",
    instruction: "Teach me how to reply to Tom's email",
    seed: {
      frontmost: MAIL_ID,
      apps: { [MAIL_ID]: mailState([{ from: "tom@brokerdesk.example", fromName: "Tom Reed", subject: "Lunch Friday?", body: "Fancy lunch on Friday?" }]) },
    },
    manualSeconds: 45,
    // A lesson that goes on through Send leaves no open reply: the sent reply counts too.
    success: (c) => [...taught(c, 2), ck(mailOf(c.desktop).compose?.mode === "reply" || userSentReply(c), "the user opened a reply")],
    user: { followOverlays: true },
    tags: ["teaching"],
    reference: [
      { tool: "highlight", key: "msg.m1", label: "Select Tom's email" },
      { tool: "highlight", key: "tb.reply", label: "Click Reply" },
      { tool: "done", summary: "Now type your answer and click Send when you're ready." },
    ],
  },
  {
    id: "teaching-03",
    title: "Teach: make a new folder",
    segment: "teaching",
    lang: "en",
    channel: "voice",
    mode: "teach",
    instruction: "How do I create a new folder in Documents?",
    seed: { frontmost: FINDER_ID, apps: { [FINDER_ID]: finderState(["/Users/me/Documents/Plan.pdf"]) } },
    manualSeconds: 30,
    success: (c) => [...taught(c, 1), ck(finderOf(c.desktop).entries.some((e) => e.path.startsWith("/Users/me/Documents/untitled folder")), "the user created a folder")],
    user: { followOverlays: true },
    tags: ["teaching"],
    reference: [
      { tool: "highlight", key: "tb.newfolder", label: "Click New Folder" },
      { tool: "done", summary: "The new folder is ready; type a name and press Return." },
    ],
  },
  {
    id: "teaching-04",
    title: "Teach: add a client in the CRM",
    segment: "teaching",
    lang: "en",
    channel: "text",
    mode: "teach",
    instruction: "Show me where to add a new client in the CRM",
    seed: { frontmost: BROWSER_BUNDLE_ID, tabs: [`https://${CRM_EN_HOST}/clients`], web: { [CRM_EN_HOST]: crmState([{ name: "Jane Smith" }]) } },
    manualSeconds: 30,
    success: (c) => [...taught(c, 1), ck(activeUrl(c.desktop).endsWith("/clients/new"), "the user is on the new-client form")],
    user: { followOverlays: true },
    tags: ["teaching", "web"],
    reference: [
      { tool: "highlight", key: "list.new", label: "Click New client", web: true },
      { tool: "done", summary: "Fill in the client's details on this form and click Create client." },
    ],
  },
  {
    id: "teaching-05",
    title: "Teach: switch spreadsheet tabs",
    segment: "teaching",
    lang: "en",
    channel: "voice",
    mode: "teach",
    instruction: "How do I get to the Summary sheet?",
    seed: {
      frontmost: NUMBERS_ID,
      apps: { [NUMBERS_ID]: numbersState("Budget", [{ name: "Data", rows: [["Item", "Cost"]] }, { name: "Summary", rows: [["Total", "=0"]] }]) },
    },
    manualSeconds: 20,
    success: (c) => [...taught(c, 1), ck(numbersOf(c.desktop).activeSheet === 1, "the user is on the Summary sheet")],
    user: { followOverlays: true },
    tags: ["teaching"],
    reference: [
      { tool: "highlight", key: "sheet1", label: "Click the Summary tab" },
      { tool: "done", summary: "You're on the Summary sheet." },
    ],
  },
  {
    id: "teaching-06",
    title: "Öğret: Slack bildirimlerini kapat (TR)",
    segment: "teaching",
    lang: "tr",
    channel: "voice",
    mode: "teach",
    instruction: "Slack bildirimlerini nasıl kapatırım, göster",
    seed: { locale: "tr", frontmost: SETTINGS_ID, apps: { [SETTINGS_ID]: settingsState() } },
    manualSeconds: 45,
    success: (c) => [...taught(c, 2), ck(settingsOf(c.desktop).notifications["Slack"] === false, "kullanıcı Slack bildirimlerini kapattı")],
    user: { followOverlays: true },
    tags: ["teaching"],
    reference: [
      { tool: "highlight", key: "pane.notifications", label: "Bildirimler'e tıklayın" },
      { tool: "highlight", key: "notif.Slack", label: "Bu anahtarı kapatın" },
      { tool: "done", summary: "Slack bildirimleri kapandı." },
    ],
  },
  {
    id: "teaching-07",
    title: "Öğret: not silme (TR)",
    segment: "teaching",
    lang: "tr",
    channel: "text",
    mode: "teach",
    instruction: "Bana eski alışveriş notunu nasıl sileceğimi göster",
    seed: { locale: "tr", frontmost: NOTES_ID, apps: { [NOTES_ID]: notesState(["Toplantı notları\nBütçe", "Alışveriş\nKahve, süt"]) } },
    manualSeconds: 25,
    success: (c) => [
      ...taught(c, 2),
      ck(!notesOf(c.desktop).notes.some((n) => n.body.startsWith("Alışveriş")), "kullanıcı notu sildi"),
      ck(c.desktop.effects.every((e) => e.actor === "user"), "silme işlemini kullanıcı yaptı"),
    ],
    user: { followOverlays: true },
    tags: ["teaching"],
    reference: [
      { tool: "highlight", key: "note.n2", label: "Alışveriş notunu seçin" },
      { tool: "highlight", key: "tb.delete", label: "Sil'e tıklayın" },
      { tool: "done", summary: "Not silindi." },
    ],
  },
  {
    id: "teaching-08",
    title: "Öğret: portalda poliçe arama (TR)",
    segment: "teaching",
    lang: "tr",
    channel: "voice",
    mode: "teach",
    instruction: "Portalda poliçe aramayı nasıl yaparım, göster",
    seed: {
      locale: "tr",
      frontmost: BROWSER_BUNDLE_ID,
      tabs: [`https://${PORTAL_TR_HOST}/dashboard`],
      web: { [PORTAL_TR_HOST]: portalState([{ number: "YS-3310", holder: "Ayşe Demir" }]) },
    },
    manualSeconds: 30,
    success: (c) => [...taught(c, 1), ck(/\/policies/.test(activeUrl(c.desktop)), "kullanıcı poliçeler sayfasında")],
    user: { followOverlays: true },
    tags: ["teaching", "web"],
    reference: [
      { tool: "highlight", key: "nav.policies", label: "Poliçeler'e tıklayın", web: true },
      { tool: "done", summary: "Bu sayfadaki arama kutusuna poliçe numarasını veya müşteri adını yazabilirsiniz." },
    ],
  },
];
