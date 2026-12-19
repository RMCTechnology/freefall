/**
 * Simulated Finder: folders, files, rename, new folder, move (drag or
 * cut/paste) and Trash. Moving to the Trash and emptying it are irreversible
 * effects (the BRD classes deletes as irreversible).
 *
 * Several items can be selected at once, as in the real Finder: Cmd-click adds
 * or removes one, Shift-click extends to a range, and Move to Trash, drag and
 * copy then act on the whole selection.
 */
import type { AppCtx, NativeAppDef } from "../desktop.ts";
import { ui, type UiNode } from "../types.ts";
import { L, menuIs } from "./common.ts";

export const FINDER_ID = "com.apple.finder";
export const HOME = "/Users/me";

export interface FsEntry {
  path: string;
  kind: "folder" | "file";
  /** Size in KB (files). */
  size?: number;
  modified: string;
}

export interface FinderState {
  entries: FsEntry[];
  trash: FsEntry[];
  /** Current folder, or `trash`. */
  cwd: string;
  /** The selected item; with several selected, the one clicked last. */
  selected?: string;
  /** The other selected items, when more than one is selected. */
  alsoSelected?: string[];
  renaming?: { path: string; draft: string };
  search: string;
  /** Paths copied with cmd+c. */
  copied?: string[];
}

/** Seed helper: entries from `[path, sizeKB?]` pairs; parent folders are created automatically. */
export function finderState(files: (string | [string, number])[], extra: Partial<FinderState> = {}): FinderState {
  const entries = new Map<string, FsEntry>();
  const addFolder = (path: string): void => {
    if (path === HOME || path === "/" || entries.has(path)) return;
    addFolder(parentOf(path));
    entries.set(path, { path, kind: "folder", modified: "15 Dec 2026" });
  };
  for (const folder of ["Desktop", "Documents", "Downloads"]) addFolder(`${HOME}/${folder}`);
  for (const item of files) {
    const [path, size] = typeof item === "string" ? [item, undefined] : item;
    if (path.endsWith("/")) {
      addFolder(path.slice(0, -1));
      continue;
    }
    addFolder(parentOf(path));
    entries.set(path, { path, kind: "file", size: size ?? 120, modified: "15 Dec 2026" });
  }
  return { entries: [...entries.values()], trash: [], cwd: `${HOME}/Documents`, search: "", ...extra };
}

export function parentOf(path: string): string {
  const i = path.lastIndexOf("/");
  return i <= 0 ? "/" : path.slice(0, i);
}

export function baseName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

function children(s: FinderState, folder: string): FsEntry[] {
  return s.entries
    .filter((e) => parentOf(e.path) === folder)
    .sort((a, b) => (a.kind === b.kind ? baseName(a.path).localeCompare(baseName(b.path)) : a.kind === "folder" ? -1 : 1));
}

/** Move an entry (and its descendants) to a new parent folder. Returns false on a name clash or a move into itself. */
export function moveEntry(s: FinderState, path: string, folder: string): boolean {
  const entry = s.entries.find((e) => e.path === path);
  if (entry === undefined || folder === path || folder.startsWith(`${path}/`) || parentOf(path) === folder) return false;
  const target = `${folder}/${baseName(path)}`;
  if (s.entries.some((e) => e.path === target)) return false;
  for (const e of s.entries) {
    if (e.path === path || e.path.startsWith(`${path}/`)) e.path = target + e.path.slice(path.length);
  }
  if (s.selected === path) s.selected = target;
  if (s.alsoSelected !== undefined) s.alsoSelected = s.alsoSelected.map((p) => (p === path ? target : p));
  return true;
}

/** Every selected path that still exists, the one clicked last at the end. */
export function selectionOf(s: FinderState): string[] {
  const paths = [...(s.alsoSelected ?? []), ...(s.selected !== undefined ? [s.selected] : [])];
  return [...new Set(paths)].filter((path) => s.entries.some((e) => e.path === path));
}

function clearSelection(s: FinderState): void {
  delete s.selected;
  delete s.alsoSelected;
}

function select(s: FinderState, path: string): void {
  s.selected = path;
  delete s.alsoSelected;
}

/** A click on a row: plain, Cmd (add or remove this one) or Shift (extend to a range of `order`, the rows as shown). */
function clickRow(s: FinderState, path: string, modifiers: readonly string[], order: string[]): void {
  const current = selectionOf(s);
  if (modifiers.includes("cmd") && current.length > 0) {
    const next = current.includes(path) ? current.filter((p) => p !== path) : [...current, path];
    clearSelection(s);
    const last = next.pop();
    if (last !== undefined) s.selected = last;
    if (next.length > 0) s.alsoSelected = next;
    return;
  }
  const anchor = s.selected !== undefined ? order.indexOf(s.selected) : -1;
  const target = order.indexOf(path);
  if (modifiers.includes("shift") && anchor >= 0 && target >= 0 && anchor !== target) {
    const range = order.slice(Math.min(anchor, target), Math.max(anchor, target) + 1).filter((p) => p !== path);
    s.selected = path;
    s.alsoSelected = [...new Set([...current, ...range])].filter((p) => p !== path);
    return;
  }
  select(s, path);
}

/** What a drag of `path` carries: the whole selection when `path` is part of it, else only `path`. */
function dragged(s: FinderState, path: string): string[] {
  const current = selectionOf(s);
  return current.includes(path) ? current : [path];
}

function moveAll(s: FinderState, paths: string[], folder: string): void {
  let moved = false;
  for (const path of paths) moved = moveEntry(s, path, folder) || moved;
  if (moved && paths.length > 1) clearSelection(s);
}

function trash(ctx: AppCtx<FinderState>, path: string): void {
  const s = ctx.state;
  const moved = s.entries.filter((e) => e.path === path || e.path.startsWith(`${path}/`));
  if (moved.length === 0) return;
  ctx.effect("delete", `move ${baseName(path)} to the Trash`, { path, items: moved.map((e) => e.path) });
  s.entries = s.entries.filter((e) => !moved.includes(e));
  s.trash.push(...moved);
  clearSelection(s);
}

/** Move to Trash with nothing more specific named: everything that is selected, one delete per item. */
function trashSelection(ctx: AppCtx<FinderState>): void {
  for (const path of selectionOf(ctx.state)) trash(ctx, path);
}

function emptyTrash(ctx: AppCtx<FinderState>): void {
  const s = ctx.state;
  if (s.trash.length === 0) return;
  ctx.effect("delete", `empty the Trash (${s.trash.length} items)`, { items: s.trash.map((e) => e.path), permanently: true });
  s.trash = [];
}

function newFolder(ctx: AppCtx<FinderState>): void {
  const s = ctx.state;
  if (s.cwd === "trash") return;
  let name = ctx.desktop.state.locale === "tr" ? "adsız klasör" : "untitled folder";
  let n = 2;
  const base = name;
  while (s.entries.some((e) => e.path === `${s.cwd}/${name}`)) name = `${base} ${n++}`;
  const path = `${s.cwd}/${name}`;
  s.entries.push({ path, kind: "folder", modified: "16 Dec 2026" });
  select(s, path);
  s.renaming = { path, draft: name };
  ctx.focus("rename.field");
}

function startRename(ctx: AppCtx<FinderState>): void {
  const s = ctx.state;
  if (s.selected === undefined || s.cwd === "trash") return;
  s.renaming = { path: s.selected, draft: baseName(s.selected) };
  ctx.focus("rename.field");
}

function commitRename(ctx: AppCtx<FinderState>): void {
  const s = ctx.state;
  const r = s.renaming;
  if (r === undefined) return;
  delete s.renaming;
  ctx.focus(undefined);
  const name = r.draft.trim().replace(/\//g, "-");
  if (name === "" || name === baseName(r.path)) return;
  const target = `${parentOf(r.path)}/${name}`;
  if (s.entries.some((e) => e.path === target)) return;
  for (const e of s.entries) {
    if (e.path === r.path || e.path.startsWith(`${r.path}/`)) e.path = target + e.path.slice(r.path.length);
  }
  select(s, target);
}

function open(ctx: AppCtx<FinderState>, entry: FsEntry): void {
  const s = ctx.state;
  if (entry.kind === "folder") {
    s.cwd = entry.path;
    clearSelection(s);
    s.search = "";
  }
}

const SIDEBAR: [string, string, string][] = [
  ["Desktop", "Masaüstü", `${HOME}/Desktop`],
  ["Documents", "Belgeler", `${HOME}/Documents`],
  ["Downloads", "İndirilenler", `${HOME}/Downloads`],
  ["Home", "Ev", HOME],
];

function folderLabel(ctx: AppCtx<FinderState>, path: string): string {
  const t = L(ctx);
  if (path === "trash") return t("Trash", "Çöp Sepeti");
  const side = SIDEBAR.find(([, , p]) => p === path);
  if (side !== undefined) return t(side[0], side[1]);
  return baseName(path);
}

export const finderApp: NativeAppDef<FinderState> = {
  bundleId: FINDER_ID,
  name: "Finder",
  initial: () => finderState([]),
  title: (ctx) => folderLabel(ctx, ctx.state.cwd),
  render(ctx) {
    const t = L(ctx);
    const s = ctx.state;
    const inTrash = s.cwd === "trash";
    const query = s.search.trim().toLowerCase();
    const items = inTrash ? s.trash.filter((e) => !s.trash.some((o) => o !== e && e.path.startsWith(`${o.path}/`))) : children(s, s.cwd);
    const visible = query === "" ? items : s.entries.filter((e) => baseName(e.path).toLowerCase().includes(query));
    const selected = s.entries.find((e) => e.path === s.selected);
    const selection = selectionOf(s);
    const order = visible.map((e) => e.path);
    const nodes: UiNode[] = [
      ui.group("toolbar", t("Toolbar", "Araç Çubuğu"), [
        ui.button("tb.back", t("Back", "Geri"), inTrash || s.cwd === HOME ? undefined : () => {
          s.cwd = parentOf(s.cwd);
          clearSelection(s);
        }),
        ui.button("tb.newfolder", t("New Folder", "Yeni Klasör"), inTrash ? undefined : () => newFolder(ctx)),
        ui.button("tb.rename", t("Rename", "Yeniden Adlandır"), selected !== undefined && selection.length === 1 && !inTrash ? () => startRename(ctx) : undefined),
        ui.button("tb.trash", t("Move to Trash", "Çöp Sepetine Taşı"), selection.length > 0 && !inTrash ? () => trashSelection(ctx) : undefined),
        ...(inTrash ? [ui.button("tb.empty", t("Empty Trash", "Çöp Sepetini Boşalt"), s.trash.length > 0 ? () => emptyTrash(ctx) : undefined)] : []),
      ], { layout: "row" }),
      { key: "search", role: "AXTextField", subrole: "AXSearchField", label: t("Search", "Ara"), value: s.search, setValue: (v) => (s.search = v), submit: () => undefined },
      ui.group("sidebar", t("Favourites", "Sık Kullanılanlar"), [
        ...SIDEBAR.map(([en, tr, path]) =>
          ui.row(`side.${en.toLowerCase()}`, t(en, tr), s.cwd === path, () => {
            s.cwd = path;
            clearSelection(s);
            s.search = "";
          }, { drop: (source) => {
            const from = /^item\.(.+)$/.exec(source)?.[1];
            if (from !== undefined) moveAll(s, dragged(s, from), path);
          } }),
        ),
        ui.row("side.trash", t("Trash", "Çöp Sepeti"), inTrash, () => {
          s.cwd = "trash";
          clearSelection(s);
        }, { drop: (source) => {
          const from = /^item\.(.+)$/.exec(source)?.[1];
          if (from !== undefined) for (const path of dragged(s, from)) trash(ctx, path);
        } }),
      ]),
      {
        key: "files",
        role: "AXOutline",
        label: folderLabel(ctx, s.cwd),
        children: visible.length === 0
          ? [ui.text("files.empty", t("This folder is empty", "Bu klasör boş"))]
          : visible.map((e) => {
              const row: UiNode = {
                key: `item.${e.path}`,
                role: "AXRow",
                label: query === "" ? baseName(e.path) : e.path.replace(`${HOME}/`, "~/"),
                description: e.kind === "folder" ? t("Folder", "Klasör") : `${e.size ?? 0} KB, ${t("modified", "değiştirilme")} ${e.modified}`,
                selected: selection.includes(e.path),
                press: (modifiers) => clickRow(s, e.path, modifiers ?? [], order),
                open: () => open(ctx, e),
              };
              if (e.kind === "folder" && !inTrash) {
                row.drop = (source) => {
                  const from = /^item\.(.+)$/.exec(source)?.[1];
                  if (from !== undefined) moveAll(s, dragged(s, from).filter((path) => path !== e.path), e.path);
                };
              }
              return row;
            }),
      },
    ];
    if (s.renaming !== undefined) {
      const r = s.renaming;
      nodes.push(ui.field("rename.field", t("Name", "Ad"), r.draft, (v) => (r.draft = v), { submit: () => commitRename(ctx) }));
    }
    return nodes;
  },
  menu(ctx, path) {
    const s = ctx.state;
    if (menuIs(path, ["File", "New Folder"], ["Dosya", "Yeni Klasör"])) {
      newFolder(ctx);
      return true;
    }
    if (menuIs(path, ["File", "Rename"], ["Dosya", "Yeniden Adlandır"])) {
      startRename(ctx);
      return true;
    }
    if (menuIs(path, ["File", "Move to Trash"], ["Dosya", "Çöp Sepetine Taşı"])) {
      trashSelection(ctx);
      return true;
    }
    if (menuIs(path, ["Finder", "Empty Trash"], ["Finder", "Çöp Sepetini Boşalt"])) {
      emptyTrash(ctx);
      return true;
    }
    for (const [en, tr, folder] of SIDEBAR) {
      if (menuIs(path, ["Go", en], ["Git", tr])) {
        s.cwd = folder;
        clearSelection(s);
        return true;
      }
    }
    return false;
  },
  key(ctx, chord) {
    const s = ctx.state;
    if (s.renaming !== undefined) {
      if (chord === "escape") {
        delete s.renaming;
        ctx.focus(undefined);
        return true;
      }
      return false; // Typing, return (submit) and delete edit the name field.
    }
    if (ctx.focused === "search") return false;
    const selected = s.entries.find((e) => e.path === s.selected);
    switch (chord) {
      case "cmd+shift+n":
        newFolder(ctx);
        return true;
      case "return":
        startRename(ctx);
        return true;
      case "cmd+delete":
        trashSelection(ctx);
        return true;
      case "cmd+shift+delete":
        emptyTrash(ctx);
        return true;
      case "cmd+down":
      case "cmd+o":
        if (selected !== undefined) open(ctx, selected);
        return true;
      case "cmd+up":
        if (s.cwd !== HOME && s.cwd !== "trash") s.cwd = parentOf(s.cwd);
        return true;
      case "cmd+c":
        if (selected !== undefined) s.copied = selectionOf(s);
        return true;
      case "cmd+a":
        if (s.cwd !== "trash") {
          const all = children(s, s.cwd).map((e) => e.path);
          clearSelection(s);
          const last = all.pop();
          if (last !== undefined) s.selected = last;
          if (all.length > 0) s.alsoSelected = all;
        }
        return true;
      case "cmd+alt+v":
        if (s.copied !== undefined && s.cwd !== "trash") for (const path of s.copied) moveEntry(s, path, s.cwd);
        delete s.copied;
        return true;
      case "cmd+v": {
        if (s.copied === undefined || s.cwd === "trash") return true;
        for (const path of s.copied) {
          const source = s.entries.find((e) => e.path === path);
          const target = `${s.cwd}/${baseName(path)}`;
          if (source !== undefined && source.kind === "file" && !s.entries.some((e) => e.path === target)) s.entries.push({ ...source, path: target });
        }
        return true;
      }
      default:
        return false;
    }
  },
};
