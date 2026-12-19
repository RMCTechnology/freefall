/**
 * Simulated spreadsheet (Numbers): one document with sheets, a formula bar
 * and a small formula engine (arithmetic, SUM/AVERAGE/MIN/MAX/COUNT).
 * Editing and saving are reversible; exporting writes a CSV file to Finder.
 */
import type { AppCtx, NativeAppDef } from "../desktop.ts";
import { ui, type UiNode } from "../types.ts";
import { L, menuIs } from "./common.ts";
import { FINDER_ID, HOME, type FinderState } from "./finder.ts";

export const NUMBERS_ID = "com.apple.iWork.Numbers";

export interface Sheet {
  name: string;
  /** Raw cell input by address (`B3`); formulas start with `=`. */
  cells: Record<string, string>;
}

export interface NumbersState {
  docName: string;
  sheets: Sheet[];
  activeSheet: number;
  selected: string;
  saved: boolean;
  /** Folder where the document lives (for exports). */
  folder: string;
  /** Path of the last export, shown in the window so the result is visible without opening Finder. */
  exportedTo?: string;
}

export const COLUMNS = ["A", "B", "C", "D", "E", "F", "G"] as const;

export function numbersState(docName: string, sheets: { name: string; rows: (string | number)[][] }[], extra: Partial<NumbersState> = {}): NumbersState {
  return {
    docName,
    activeSheet: 0,
    selected: "A1",
    saved: true,
    folder: `${HOME}/Documents`,
    ...extra,
    sheets: sheets.map((sheet) => {
      const cells: Record<string, string> = {};
      sheet.rows.forEach((row, r) =>
        row.forEach((value, c) => {
          if (value !== "") cells[`${COLUMNS[c] as string}${r + 1}`] = String(value);
        }),
      );
      return { name: sheet.name, cells };
    }),
  };
}

/* ------------------------------------------------------------------ */
/* Formula engine                                                      */
/* ------------------------------------------------------------------ */

type Value = number | string;

/** Evaluate a cell to its display value (numbers or text; `#ERROR` / `#CYCLE` on failure). */
export function cellValue(sheet: Sheet, address: string, visiting: Set<string> = new Set()): Value {
  const raw = sheet.cells[address.toUpperCase()];
  if (raw === undefined || raw.trim() === "") return "";
  const text = raw.trim();
  if (!text.startsWith("=")) {
    const n = parseNumber(text);
    return n !== undefined ? n : raw;
  }
  if (visiting.has(address)) return "#CYCLE";
  visiting.add(address);
  try {
    const parser = new FormulaParser(text.slice(1), (ref) => {
      const v = cellValue(sheet, ref, visiting);
      if (typeof v === "string" && v.startsWith("#")) throw new Error(v);
      return v;
    });
    const result = parser.parse();
    return Number.isFinite(result) ? result : "#ERROR";
  } catch (error) {
    const message = (error as Error).message;
    return message.startsWith("#") ? message : "#ERROR";
  } finally {
    visiting.delete(address);
  }
}

/** Parse a number written by a user: `1,234.50`, `1.234,50`, `£12`, `₺1.200`, `45%`. */
export function parseNumber(text: string): number | undefined {
  let t = text.replace(/[£$€₺\s]/g, "");
  const percent = t.endsWith("%");
  if (percent) t = t.slice(0, -1);
  if (/^-?\d{1,3}(\.\d{3})+(,\d+)?$/.test(t)) t = t.replace(/\./g, "").replace(",", ".");
  else if (/^-?\d+,\d{1,2}$/.test(t)) t = t.replace(",", ".");
  else t = t.replace(/,/g, "");
  if (!/^-?\d+(\.\d+)?$/.test(t)) return undefined;
  const n = Number(t);
  return percent ? n / 100 : n;
}

/** Format a display value. */
export function formatValue(value: Value): string {
  if (typeof value === "string") return value;
  return Number.isInteger(value) ? String(value) : String(Math.round(value * 100) / 100);
}

function expandRange(from: string, to: string): string[] {
  const a = /^([A-Z]+)(\d+)$/.exec(from);
  const b = /^([A-Z]+)(\d+)$/.exec(to);
  if (a === null || b === null) throw new Error("#ERROR");
  const c1 = COLUMNS.indexOf(a[1] as (typeof COLUMNS)[number]);
  const c2 = COLUMNS.indexOf(b[1] as (typeof COLUMNS)[number]);
  if (c1 < 0 || c2 < 0) throw new Error("#ERROR");
  const out: string[] = [];
  for (let c = Math.min(c1, c2); c <= Math.max(c1, c2); c++) {
    for (let r = Math.min(Number(a[2]), Number(b[2])); r <= Math.max(Number(a[2]), Number(b[2])); r++) out.push(`${COLUMNS[c] as string}${r}`);
  }
  return out;
}

class FormulaParser {
  #pos = 0;
  readonly #src: string;
  readonly #lookup: (ref: string) => Value;

  constructor(src: string, lookup: (ref: string) => Value) {
    this.#src = src.replace(/\s+/g, "").toUpperCase().replace(/;/g, ",");
    this.#lookup = lookup;
  }

  parse(): number {
    const v = this.#expr();
    if (this.#pos !== this.#src.length) throw new Error("#ERROR");
    return v;
  }

  #peek(): string {
    return this.#src[this.#pos] ?? "";
  }

  #expr(): number {
    let v = this.#term();
    while (this.#peek() === "+" || this.#peek() === "-") {
      const op = this.#src[this.#pos++];
      const r = this.#term();
      v = op === "+" ? v + r : v - r;
    }
    return v;
  }

  #term(): number {
    let v = this.#factor();
    while (this.#peek() === "*" || this.#peek() === "/") {
      const op = this.#src[this.#pos++];
      const r = this.#factor();
      v = op === "*" ? v * r : v / r;
    }
    return v;
  }

  #num(v: Value): number {
    if (typeof v === "number") return v;
    if (v === "") return 0;
    const n = parseNumber(v);
    if (n === undefined) throw new Error("#ERROR");
    return n;
  }

  #factor(): number {
    const ch = this.#peek();
    if (ch === "-") {
      this.#pos++;
      return -this.#factor();
    }
    if (ch === "(") {
      this.#pos++;
      const v = this.#expr();
      if (this.#src[this.#pos++] !== ")") throw new Error("#ERROR");
      return v;
    }
    const rest = this.#src.slice(this.#pos);
    const num = /^\d+(\.\d+)?/.exec(rest);
    if (num !== null) {
      this.#pos += num[0].length;
      return Number(num[0]);
    }
    const fn = /^(SUM|AVERAGE|MIN|MAX|COUNT|TOPLA|ORTALAMA)\(/.exec(rest);
    if (fn !== null) {
      this.#pos += fn[0].length;
      const values: number[] = [];
      for (;;) {
        const range = /^([A-Z]+\d+):([A-Z]+\d+)/.exec(this.#src.slice(this.#pos));
        if (range !== null) {
          this.#pos += range[0].length;
          for (const ref of expandRange(range[1] as string, range[2] as string)) {
            const v = this.#lookup(ref);
            if (v !== "" && (typeof v === "number" || parseNumber(v) !== undefined)) values.push(this.#num(v));
          }
        } else values.push(this.#expr());
        if (this.#peek() === ",") {
          this.#pos++;
          continue;
        }
        break;
      }
      if (this.#src[this.#pos++] !== ")") throw new Error("#ERROR");
      switch (fn[1]) {
        case "SUM":
        case "TOPLA":
          return values.reduce((a, b) => a + b, 0);
        case "AVERAGE":
        case "ORTALAMA":
          return values.length === 0 ? 0 : values.reduce((a, b) => a + b, 0) / values.length;
        case "MIN":
          return Math.min(...values);
        case "MAX":
          return Math.max(...values);
        default:
          return values.length;
      }
    }
    const ref = /^[A-Z]+\d+/.exec(rest);
    if (ref !== null) {
      this.#pos += ref[0].length;
      return this.#num(this.#lookup(ref[0]));
    }
    throw new Error("#ERROR");
  }
}

/* ------------------------------------------------------------------ */
/* App                                                                 */
/* ------------------------------------------------------------------ */

function usedRows(sheet: Sheet): number {
  let max = 0;
  for (const address of Object.keys(sheet.cells)) max = Math.max(max, Number(/\d+$/.exec(address)?.[0] ?? 0));
  return max;
}

function moveSelection(s: NumbersState, dc: number, dr: number): void {
  const m = /^([A-Z]+)(\d+)$/.exec(s.selected);
  if (m === null) return;
  const c = Math.max(0, Math.min(COLUMNS.length - 1, COLUMNS.indexOf(m[1] as (typeof COLUMNS)[number]) + dc));
  const r = Math.max(1, Number(m[2]) + dr);
  s.selected = `${COLUMNS[c] as string}${r}`;
}

function exportCsv(ctx: AppCtx<NumbersState>): boolean {
  const s = ctx.state;
  const finder = ctx.desktop.state.apps[FINDER_ID] as FinderState | undefined;
  if (finder === undefined) return false;
  const path = `${s.folder}/${s.docName.replace(/\.numbers$/i, "")}.csv`;
  if (!finder.entries.some((e) => e.path === path)) finder.entries.push({ path, kind: "file", size: 4, modified: "16 Dec 2026" });
  s.exportedTo = path;
  return true;
}

export const numbersApp: NativeAppDef<NumbersState> = {
  bundleId: NUMBERS_ID,
  name: "Numbers",
  aliases: ["Spreadsheet", "Excel", "Tablo", "Hesap Tablosu"],
  initial: () => numbersState("Untitled", [{ name: "Sheet 1", rows: [] }]),
  title: (ctx) => `${ctx.state.docName}${ctx.state.saved ? "" : ` — ${L(ctx)("Edited", "Düzenlendi")}`}`,
  render(ctx) {
    const t = L(ctx);
    const s = ctx.state;
    const sheet = s.sheets[s.activeSheet] as Sheet;
    const rows = Math.max(12, usedRows(sheet) + 3);
    const setCell = (address: string, value: string): void => {
      if (value === "") delete sheet.cells[address];
      else sheet.cells[address] = value;
      s.saved = false;
    };
    const tableRows: UiNode[] = [];
    for (let r = 1; r <= rows; r++) {
      tableRows.push({
        key: `row${r}`,
        role: "AXRow",
        label: `${t("Row", "Satır")} ${r}`,
        layout: "row",
        children: COLUMNS.map((col) => {
          const address = `${col}${r}`;
          const display = formatValue(cellValue(sheet, address));
          const cell: UiNode = {
            key: `cell.${address}`,
            role: "AXCell",
            label: address,
            value: display,
            selected: s.selected === address,
            replaceOnType: true,
            setValue: (v) => setCell(address, v),
            submit: () => {
              moveSelection(s, 0, 1);
              ctx.focus(`cell.${s.selected}`);
            },
            press: () => {
              s.selected = address;
            },
          };
          return cell;
        }),
      });
    }
    return [
      ui.group("toolbar", t("Toolbar", "Araç Çubuğu"), [
        ...s.sheets.map((sh, i) => ui.radio(`sheet${i}`, sh.name, i === s.activeSheet, () => {
          s.activeSheet = i;
          s.selected = "A1";
        })),
        ui.button("tb.save", t("Save", "Kaydet"), () => {
          s.saved = true;
        }),
      ], { layout: "row" }),
      ui.field("formula", t("Formula", "Formül"), sheet.cells[s.selected] ?? "", (v) => setCell(s.selected, v), {
        description: `${t("Editing cell", "Düzenlenen hücre")} ${s.selected}`,
        submit: () => moveSelection(s, 0, 1),
      }),
      { key: "table", role: "AXTable", label: sheet.name, children: tableRows },
      ...(s.exportedTo !== undefined ? [ui.text("exported", `${t("Exported to", "Dışa aktarıldı:")} ${s.exportedTo.replace(/^\/Users\/me\//, "~/")}`)] : []),
    ];
  },
  menu(ctx, path) {
    if (menuIs(path, ["File", "Save"], ["Dosya", "Kaydet"])) {
      ctx.state.saved = true;
      return true;
    }
    if (menuIs(path, ["File", "Export To", "CSV"], ["Dosya", "Dışa Aktar", "CSV"])) {
      ctx.state.saved = true;
      return exportCsv(ctx);
    }
    return false;
  },
  key(ctx, chord) {
    const s = ctx.state;
    const focusedCell = ctx.focused?.startsWith("cell.") === true;
    switch (chord) {
      case "cmd+s":
        s.saved = true;
        return true;
      case "tab":
        moveSelection(s, 1, 0);
        if (focusedCell) ctx.focus(`cell.${s.selected}`);
        return true;
      case "shift+tab":
        moveSelection(s, -1, 0);
        if (focusedCell) ctx.focus(`cell.${s.selected}`);
        return true;
      case "up":
      case "down":
      case "left":
      case "right":
        moveSelection(s, chord === "left" ? -1 : chord === "right" ? 1 : 0, chord === "up" ? -1 : chord === "down" ? 1 : 0);
        if (focusedCell) ctx.focus(`cell.${s.selected}`);
        return true;
      default:
        return false;
    }
  },
};
