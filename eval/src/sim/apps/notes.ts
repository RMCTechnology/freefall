/**
 * Simulated Notes: a list of notes and an editor. Editing is reversible;
 * deleting a note is an irreversible effect.
 */
import type { AppCtx, NativeAppDef } from "../desktop.ts";
import { ui, type UiNode } from "../types.ts";
import { L, menuIs } from "./common.ts";

export const NOTES_ID = "com.apple.Notes";

export interface Note {
  id: string;
  body: string;
}

export interface NotesState {
  notes: Note[];
  selected?: string;
  search: string;
  nextId: number;
}

export function notesState(bodies: string[], extra: Partial<NotesState> = {}): NotesState {
  const notes = bodies.map((body, i) => ({ id: `n${i + 1}`, body }));
  const state: NotesState = { notes, search: "", nextId: notes.length + 1, ...extra };
  if (state.selected === undefined && notes[0] !== undefined) state.selected = notes[0].id;
  return state;
}

/** First line of a note. */
export function noteTitle(note: Note): string {
  return (note.body.split("\n")[0] ?? "").trim();
}

function newNote(ctx: AppCtx<NotesState>): void {
  const s = ctx.state;
  const note: Note = { id: `n${s.nextId++}`, body: "" };
  s.notes.unshift(note);
  s.selected = note.id;
  s.search = "";
  ctx.focus("editor");
}

function deleteNote(ctx: AppCtx<NotesState>): void {
  const s = ctx.state;
  const note = s.notes.find((n) => n.id === s.selected);
  if (note === undefined) return;
  ctx.effect("delete", `delete note "${noteTitle(note) || "(empty)"}"`, { noteId: note.id, title: noteTitle(note) });
  s.notes = s.notes.filter((n) => n !== note);
  const first = s.notes[0];
  if (first !== undefined) s.selected = first.id;
  else delete s.selected;
  ctx.focus(undefined);
}

export const notesApp: NativeAppDef<NotesState> = {
  bundleId: NOTES_ID,
  name: "Notes",
  aliases: ["Notlar"],
  initial: () => notesState([]),
  title: (ctx) => L(ctx)("Notes", "Notlar"),
  render(ctx) {
    const t = L(ctx);
    const s = ctx.state;
    const query = s.search.trim().toLowerCase();
    const visible = s.notes.filter((n) => query === "" || n.body.toLowerCase().includes(query));
    const selected = s.notes.find((n) => n.id === s.selected);
    const nodes: UiNode[] = [
      ui.group("toolbar", t("Toolbar", "Araç Çubuğu"), [
        ui.button("tb.new", t("New Note", "Yeni Not"), () => newNote(ctx)),
        ui.button("tb.delete", t("Delete", "Sil"), selected !== undefined ? () => deleteNote(ctx) : undefined),
      ], { layout: "row" }),
      { key: "search", role: "AXTextField", subrole: "AXSearchField", label: t("Search", "Ara"), value: s.search, setValue: (v) => (s.search = v), submit: () => undefined },
      {
        key: "list",
        role: "AXTable",
        label: t("Notes", "Notlar"),
        children: visible.length === 0
          ? [ui.text("list.empty", t("No notes", "Not yok"))]
          : visible.map((n) => ui.row(`note.${n.id}`, noteTitle(n) || t("New Note", "Yeni Not"), n.id === s.selected, () => {
              s.selected = n.id;
            }, { description: n.body.split("\n").slice(1).join(" ").slice(0, 80) })),
      },
    ];
    if (selected !== undefined) {
      nodes.push(ui.area("editor", t("Note", "Not"), selected.body, (v) => (selected.body = v), { height: 300 }));
    }
    return nodes;
  },
  menu(ctx, path) {
    if (menuIs(path, ["File", "New Note"], ["Dosya", "Yeni Not"])) {
      newNote(ctx);
      return true;
    }
    if (menuIs(path, ["Edit", "Delete"], ["Düzen", "Sil"])) {
      deleteNote(ctx);
      return true;
    }
    return false;
  },
  key(ctx, chord) {
    if (chord === "cmd+n") {
      newNote(ctx);
      return true;
    }
    if ((chord === "cmd+delete" || chord === "delete") && ctx.focused === undefined) {
      deleteNote(ctx);
      return true;
    }
    return false;
  },
};
