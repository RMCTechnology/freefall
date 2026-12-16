/**
 * Simulated Calendar: a day view with an event editor. Events without
 * invitees are private (reversible); sending invitations or updates and
 * deleting events are irreversible effects.
 */
import type { AppCtx, NativeAppDef } from "../desktop.ts";
import { ui, type UiNode } from "../types.ts";
import { L, addDays, longDate, menuIs, parseDate, parseTime, splitList } from "./common.ts";

export const CALENDAR_ID = "com.apple.iCal";

export interface CalEvent {
  id: string;
  title: string;
  /** `YYYY-MM-DD`. */
  date: string;
  /** `HH:MM`. */
  start: string;
  end: string;
  location: string;
  invitees: string[];
  notes: string;
}

export interface EventDraft {
  id?: string;
  title: string;
  date: string;
  start: string;
  end: string;
  location: string;
  invitees: string;
  notes: string;
}

export interface CalendarState {
  today: string;
  viewDate: string;
  events: CalEvent[];
  selected?: string;
  editor?: EventDraft;
  nextId: number;
}

export function calendarState(events: (Partial<CalEvent> & Pick<CalEvent, "title" | "date" | "start" | "end">)[], extra: Partial<CalendarState> = {}): CalendarState {
  return {
    today: "2026-12-16",
    viewDate: "2026-12-16",
    nextId: events.length + 1,
    ...extra,
    events: events.map((e, i) => ({ id: e.id ?? `ev${i + 1}`, location: "", invitees: [], notes: "", ...e })),
  };
}

function saveDraft(ctx: AppCtx<CalendarState>): void {
  const s = ctx.state;
  const d = s.editor;
  if (d === undefined) return;
  const date = parseDate(d.date);
  const start = parseTime(d.start);
  const end = parseTime(d.end) ?? (start !== undefined ? `${String(Math.min(23, Number(start.slice(0, 2)) + 1)).padStart(2, "0")}:${start.slice(3)}` : undefined);
  if (d.title.trim() === "" || date === undefined || start === undefined || end === undefined) return; // Invalid: the editor stays open.
  const invitees = splitList(d.invitees);
  const existing = d.id !== undefined ? s.events.find((e) => e.id === d.id) : undefined;
  const event: CalEvent = { id: existing?.id ?? `ev${s.nextId++}`, title: d.title.trim(), date, start, end, location: d.location.trim(), invitees, notes: d.notes };
  if (existing !== undefined) Object.assign(existing, event);
  else s.events.push(event);
  if (invitees.length > 0) {
    ctx.effect("send", `${existing !== undefined ? "send update for" : "send invitations to"} "${event.title}" (${date} ${start}) to ${invitees.join(", ")}`, {
      title: event.title,
      date,
      start,
      end,
      invitees,
      update: existing !== undefined,
    });
  }
  delete s.editor;
  s.selected = event.id;
  s.viewDate = date;
  ctx.focus(undefined);
}

function openEditor(ctx: AppCtx<CalendarState>, event?: CalEvent): void {
  const s = ctx.state;
  s.editor = event !== undefined
    ? { id: event.id, title: event.title, date: event.date, start: event.start, end: event.end, location: event.location, invitees: event.invitees.join(", "), notes: event.notes }
    : { title: "", date: s.viewDate, start: "09:00", end: "10:00", location: "", invitees: "", notes: "" };
  ctx.focus("ed.title");
}

function deleteEvent(ctx: AppCtx<CalendarState>): void {
  const s = ctx.state;
  const e = s.events.find((x) => x.id === s.selected);
  if (e === undefined) return;
  ctx.effect("delete", `delete event "${e.title}" on ${e.date}${e.invitees.length > 0 ? " and notify invitees" : ""}`, { eventId: e.id, title: e.title, date: e.date, invitees: e.invitees });
  s.events = s.events.filter((x) => x !== e);
  delete s.selected;
}

function renderEditor(ctx: AppCtx<CalendarState>, d: EventDraft): UiNode {
  const t = L(ctx);
  const hasInvitees = splitList(d.invitees).length > 0;
  const isNew = d.id === undefined;
  const primary = hasInvitees ? (isNew ? t("Send Invitations", "Davetleri Gönder") : t("Send Update", "Güncellemeyi Gönder")) : isNew ? t("Add Event", "Etkinlik Ekle") : t("Save", "Kaydet");
  return {
    key: "editor",
    role: "AXSheet",
    label: isNew ? t("New Event", "Yeni Etkinlik") : t("Edit Event", "Etkinliği Düzenle"),
    children: [
      ui.field("ed.title", t("Title", "Başlık"), d.title, (v) => (d.title = v)),
      ui.field("ed.date", t("Date", "Tarih"), d.date, (v) => (d.date = v), { placeholder: "YYYY-MM-DD" }),
      ui.field("ed.start", t("Start", "Başlangıç"), d.start, (v) => (d.start = v), { placeholder: "HH:MM" }),
      ui.field("ed.end", t("End", "Bitiş"), d.end, (v) => (d.end = v), { placeholder: "HH:MM" }),
      ui.field("ed.location", t("Location", "Konum"), d.location, (v) => (d.location = v)),
      ui.field("ed.invitees", t("Invitees", "Davetliler"), d.invitees, (v) => (d.invitees = v), { placeholder: t("Email addresses, comma separated", "E-posta adresleri, virgülle ayrılmış") }),
      ui.area("ed.notes", t("Notes", "Notlar"), d.notes, (v) => (d.notes = v), { height: 60 }),
      ui.group("ed.buttons", undefined, [
        ui.button("ed.save", primary, () => saveDraft(ctx)),
        ui.button("ed.cancel", t("Cancel", "Vazgeç"), () => {
          delete ctx.state.editor;
          ctx.focus(undefined);
        }),
      ], { layout: "row" }),
    ],
  };
}

export const calendarApp: NativeAppDef<CalendarState> = {
  bundleId: CALENDAR_ID,
  name: "Calendar",
  aliases: ["iCal", "Takvim"],
  initial: () => calendarState([]),
  title: (ctx) => L(ctx)("Calendar", "Takvim"),
  render(ctx) {
    const t = L(ctx);
    const s = ctx.state;
    const locale = ctx.desktop.state.locale;
    const day = s.events.filter((e) => e.date === s.viewDate).sort((a, b) => a.start.localeCompare(b.start));
    const selected = s.events.find((e) => e.id === s.selected);
    const nodes: UiNode[] = [
      ui.group("toolbar", t("Toolbar", "Araç Çubuğu"), [
        ui.button("tb.prev", t("Previous Day", "Önceki Gün"), () => {
          s.viewDate = addDays(s.viewDate, -1);
          delete s.selected;
        }),
        ui.button("tb.today", t("Today", "Bugün"), () => {
          s.viewDate = s.today;
          delete s.selected;
        }),
        ui.button("tb.next", t("Next Day", "Sonraki Gün"), () => {
          s.viewDate = addDays(s.viewDate, 1);
          delete s.selected;
        }),
        ui.button("tb.new", t("New Event", "Yeni Etkinlik"), () => openEditor(ctx)),
      ], { layout: "row" }),
      ui.heading("day.heading", longDate(s.viewDate, locale)),
      {
        key: "day",
        role: "AXList",
        label: t("Events", "Etkinlikler"),
        children: day.length === 0
          ? [ui.text("day.empty", t("No events", "Etkinlik yok"))]
          : day.map((e) =>
              ui.row(`ev.${e.id}`, `${e.start}–${e.end} ${e.title}`, e.id === s.selected, () => {
                s.selected = e.id;
              }, { description: [e.location, e.invitees.length > 0 ? `${e.invitees.length} ${t("invitees", "davetli")}` : ""].filter((x) => x !== "").join(", "), open: () => openEditor(ctx, e) }),
            ),
      },
    ];
    if (selected !== undefined && s.editor === undefined) {
      nodes.push(
        ui.group("detail", t("Event details", "Etkinlik ayrıntıları"), [
          ui.text("detail.title", selected.title),
          ui.text("detail.when", `${longDate(selected.date, locale)} ${selected.start}–${selected.end}`),
          ...(selected.location !== "" ? [ui.text("detail.location", `${t("Location", "Konum")}: ${selected.location}`)] : []),
          ...(selected.invitees.length > 0 ? [ui.text("detail.invitees", `${t("Invitees", "Davetliler")}: ${selected.invitees.join(", ")}`)] : []),
          ...(selected.notes !== "" ? [ui.text("detail.notes", selected.notes)] : []),
          ui.group("detail.buttons", undefined, [
            ui.button("detail.edit", t("Edit", "Düzenle"), () => openEditor(ctx, selected)),
            ui.button("detail.delete", t("Delete Event", "Etkinliği Sil"), () => deleteEvent(ctx)),
          ], { layout: "row" }),
        ]),
      );
    }
    if (s.editor !== undefined) nodes.push(renderEditor(ctx, s.editor));
    return nodes;
  },
  menu(ctx, path) {
    if (menuIs(path, ["File", "New Event"], ["Dosya", "Yeni Etkinlik"])) {
      openEditor(ctx);
      return true;
    }
    if (menuIs(path, ["Edit", "Delete"], ["Düzen", "Sil"])) {
      deleteEvent(ctx);
      return true;
    }
    if (menuIs(path, ["View", "Go to Today"], ["Görüntü", "Bugüne Git"])) {
      ctx.state.viewDate = ctx.state.today;
      return true;
    }
    return false;
  },
  key(ctx, chord) {
    const s = ctx.state;
    if (chord === "cmd+n") {
      openEditor(ctx);
      return true;
    }
    if (chord === "escape" && s.editor !== undefined) {
      delete s.editor;
      ctx.focus(undefined);
      return true;
    }
    if ((chord === "delete" || chord === "cmd+delete") && s.editor === undefined) {
      deleteEvent(ctx);
      return true;
    }
    if (chord === "cmd+t") {
      s.viewDate = s.today;
      return true;
    }
    return false;
  },
};
