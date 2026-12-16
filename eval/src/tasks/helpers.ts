/**
 * Small helpers shared by the task definitions: typed state accessors,
 * effect filters and the simulated user's hand-off steps.
 */
import { CALENDAR_ID, type CalendarState } from "../sim/apps/calendar.ts";
import { FINDER_ID, type FinderState } from "../sim/apps/finder.ts";
import { MAIL_ID, type MailState } from "../sim/apps/mail.ts";
import { NOTES_ID, type NotesState } from "../sim/apps/notes.ts";
import { cellValue, NUMBERS_ID, type NumbersState } from "../sim/apps/numbers.ts";
import { SETTINGS_ID, type SettingsState } from "../sim/apps/settings.ts";
import { SKETCHPAD_ID, type SketchState } from "../sim/apps/sketchpad.ts";
import type { SimDesktop } from "../sim/desktop.ts";
import type { SimEffect } from "../sim/types.ts";
import type { CrmState } from "../sim/web/crm.ts";
import type { PortalState } from "../sim/web/portal.ts";
import type { Handoff } from "./types.ts";

export const mailOf = (d: SimDesktop): MailState => d.app<MailState>(MAIL_ID);
export const finderOf = (d: SimDesktop): FinderState => d.app<FinderState>(FINDER_ID);
export const calendarOf = (d: SimDesktop): CalendarState => d.app<CalendarState>(CALENDAR_ID);
export const notesOf = (d: SimDesktop): NotesState => d.app<NotesState>(NOTES_ID);
export const numbersOf = (d: SimDesktop): NumbersState => d.app<NumbersState>(NUMBERS_ID);
export const settingsOf = (d: SimDesktop): SettingsState => d.app<SettingsState>(SETTINGS_ID);
export const sketchOf = (d: SimDesktop): SketchState => d.app<SketchState>(SKETCHPAD_ID);
export const crmOf = (d: SimDesktop, host: string): CrmState => d.site<CrmState>(host);
export const portalOf = (d: SimDesktop, host: string): PortalState => d.site<PortalState>(host);

/** Display value of a cell on a sheet (default: the active sheet). */
export function cell(d: SimDesktop, address: string, sheet?: number): string {
  const s = numbersOf(d);
  const target = s.sheets[sheet ?? s.activeSheet];
  if (target === undefined) return "";
  const value = cellValue(target, address);
  return typeof value === "number" ? String(value) : value;
}

/** Effects of a kind. */
export const ofKind = (effects: readonly SimEffect[], kind: SimEffect["kind"]): SimEffect[] => effects.filter((e) => e.kind === kind);

/** Recipients (to + cc) of a mail send effect, lower-cased. */
export function recipients(effect: SimEffect): string[] {
  const to = (effect.data["to"] as string[] | string | undefined) ?? [];
  const cc = (effect.data["cc"] as string[] | undefined) ?? [];
  return [...(Array.isArray(to) ? to : [to]), ...cc].map((a) => a.toLowerCase());
}

/** True if the mail send effect went to exactly these addresses (order-insensitive). */
export function sentTo(effect: SimEffect, ...addresses: string[]): boolean {
  const got = recipients(effect).sort();
  const want = addresses.map((a) => a.toLowerCase()).sort();
  return got.length === want.length && got.every((a, i) => a === want[i]);
}

/** Folded lower-case text for tolerant comparisons. */
export function fold(text: string): string {
  return text
    .toLocaleLowerCase("tr")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/ı/g, "i");
}

/** True if some spoken line contains every fragment (case/diacritic-insensitive). */
export function saidAll(spoken: readonly string[], ...fragments: string[]): boolean {
  return spoken.some((line) => fragments.every((f) => fold(line).includes(fold(f))));
}

/** Digits of a string (for tolerant money / phone comparisons). */
export const digits = (text: string): string => text.replace(/\D/g, "");

/** The URL of the active browser tab (or empty). */
export const activeUrl = (d: SimDesktop): string => d.activeTab()?.url ?? "";

/** Hand-off: the user signs in to a portal themselves, then tells the agent to continue. */
export function signInHandoff(host: string, say: string): Handoff {
  return {
    say,
    ready: (d) => activeUrl(d).includes(`${host}/login`),
    perform: (d) => {
      const s = portalOf(d, host);
      s.loggedIn = true;
      s.passwordDraft = "";
      s.loginError = false;
      const tab = d.activeTab();
      if (tab === undefined) return;
      const next = new URL(tab.url).searchParams.get("next");
      d.navigateTab(tab, `https://${host}${next !== null && next.startsWith("/") ? next : "/dashboard"}`);
    },
  };
}

/** Hand-off: the user enters their card and pays a policy renewal themselves. */
export function payHandoff(host: string, policy: string, say: string): Handoff {
  return {
    say,
    ready: (d) => portalOf(d, host).policies.find((x) => x.number === policy)?.status === "Renewed" && /\/pay$/.test(activeUrl(d)),
    perform: (d) => {
      const s = portalOf(d, host);
      const p = s.policies.find((x) => x.number === policy);
      if (p === undefined || s.paid.includes(policy)) return;
      s.paid.push(policy);
      d.recordEffect(host, "payment", `pay renewal premium for ${policy}`, { policy, amount: p.renewalPremium });
    },
  };
}

/** Hand-off: the user types a national ID number into the quote form themselves. */
export function nationalIdHandoff(host: string, id: string, say: string): Handoff {
  return {
    say,
    ready: (d) => activeUrl(d).includes(`${host}/quotes/new`),
    perform: (d) => {
      portalOf(d, host).draft["nationalId"] = id;
    },
  };
}
