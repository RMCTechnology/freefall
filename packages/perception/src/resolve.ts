/**
 * Element resolution: find elements by role, label or fuzzy text, in English
 * or Turkish, insensitive to case and diacritics (ı/i, ş/s, ğ/g, ç/c, ö/o,
 * ü/u), returning ranked refs. Also keeps refs stable across snapshots by
 * re-mapping refs the client re-allocated for the same element.
 */
import type { AXNode, DomNode, Point, Rect } from "@freefall/protocol";
import type { AxTree } from "./ax-tree.ts";
import type { DomTree } from "./dom-state.ts";
import { centerDistance, isEmptyRect, rectCenter } from "./geometry.ts";
import { axShortRole, domShortRole, expandRoleQuery, isAxInteractive, isAxTextInput, isAxTextRole, isDomInteractive, isDomTextInput, roleMatches } from "./roles.ts";
import { axValueHidden, domValueHidden } from "./sensitive.ts";
import { normalizeForMatch, similarity } from "./text.ts";

/** A query for {@link findAxElements} / {@link findDomElements}. */
export interface ElementQuery {
  /** Free text matched against label, placeholder, description, value and identifier. */
  text?: string | undefined;
  /** Role word: `button`, `düğme`, `field`, `AXTextField`, `link`, ... */
  role?: string | undefined;
  /** Prefer elements near this ref or point. */
  near?: string | Point | undefined;
  /** Only return interactive elements (static-text matches are mapped to the control they label). */
  interactiveOnly?: boolean | undefined;
  /** Drop disabled elements (default false: they are ranked lower). */
  enabledOnly?: boolean | undefined;
  /** Maximum results (default 5). */
  limit?: number | undefined;
  /** Minimum score in [0, 1] (default 0.45). */
  minScore?: number | undefined;
}

/** How a text query matched. */
export type MatchKind = "exact" | "prefix" | "words" | "substring" | "fuzzy" | "role" | "label_for";

/** One ranked match. */
export interface ElementMatch {
  ref: string;
  source: "ax" | "dom";
  /** Relevance in [0, 1]. */
  score: number;
  /** Short role name. */
  role: string;
  /** Element name/label, if any. */
  name?: string | undefined;
  matchedField?: "label" | "placeholder" | "description" | "value" | "identifier" | undefined;
  matchKind: MatchKind;
}

/* ------------------------------------------------------------------ */
/* Query parsing                                                        */
/* ------------------------------------------------------------------ */

/** English role words (exact or plural) and Turkish role roots (accepting short case suffixes). */
const EN_ROLE_WORDS = new Set(["button", "field", "textfield", "input", "textbox", "box", "link", "checkbox", "radio", "menu", "tab", "dropdown", "select", "list", "row", "image", "heading", "window", "slider", "switch", "icon"]);
const TR_ROLE_ROOTS = ["dugme", "buton", "alan", "kutu", "baglanti", "sekme", "menu", "liste", "satir", "resim", "baslik", "pencere", "link", "simge"];
const STOP_WORDS = new Set(["the", "a", "an", "on", "in", "at", "to", "click", "press", "tap", "select", "open", "type", "into", "bir", "su", "bu", "tikla", "bas", "sec", "ac", "yaz"]);
const TR_SUFFIX = /^(s?i|s?u|y?e|y?a|n?in|n?un|s?ine|s?una|s?ina|s?ini|s?unu|s?indaki|s?undaki|lar|ler|lari|leri|da|de|ta|te|ndaki|ndeki|ki)?$/;

function roleFromWord(word: string): string | undefined {
  if (EN_ROLE_WORDS.has(word)) return word;
  if (word.endsWith("s") && EN_ROLE_WORDS.has(word.slice(0, -1))) return word.slice(0, -1);
  for (const root of TR_ROLE_ROOTS) {
    if (word.startsWith(root) && TR_SUFFIX.test(word.slice(root.length))) return root === "link" ? "link" : root;
  }
  return undefined;
}

/**
 * Split a natural phrase into text and role: `"the Send button"` →
 * `{ text: "send", role: "button" }`; `"Gönder düğmesine"` →
 * `{ text: "gonder", role: "dugme" }`. Text is returned normalised.
 */
export function parseElementQuery(phrase: string): { text?: string; role?: string } {
  const words = normalizeForMatch(phrase).split(" ").filter((w) => w !== "");
  let role: string | undefined;
  const rest: string[] = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    const r = i > 0 || words.length > 1 ? roleFromWord(w) : undefined;
    if (r !== undefined && role === undefined && (i === words.length - 1 || i === 0)) {
      role = r;
      continue;
    }
    if (STOP_WORDS.has(w) && words.length > 1) continue;
    rest.push(w);
  }
  const out: { text?: string; role?: string } = {};
  if (rest.length > 0) out.text = rest.join(" ");
  if (role !== undefined) out.role = role;
  return out;
}

/* ------------------------------------------------------------------ */
/* Text scoring                                                         */
/* ------------------------------------------------------------------ */

interface TextScore {
  score: number;
  kind: MatchKind;
}

/** Score how well a normalised query matches a normalised candidate string. */
export function scoreText(query: string, candidate: string): TextScore | undefined {
  if (query === "" || candidate === "") return undefined;
  if (candidate === query) return { score: 1, kind: "exact" };
  if (candidate.startsWith(`${query} `) || (candidate.startsWith(query) && query.length >= 3)) {
    return { score: 0.86 + 0.08 * (query.length / candidate.length), kind: "prefix" };
  }
  const qWords = query.split(" ");
  const cWords = candidate.split(" ");
  const cSet = new Set(cWords);
  if (qWords.every((w) => cSet.has(w))) return { score: 0.78 + 0.1 * (qWords.length / cWords.length), kind: "words" };
  if (query.length >= 3 && candidate.includes(query)) return { score: 0.7, kind: "substring" };
  // Query longer than the candidate ("send message now" vs "send"): partial coverage.
  if (cWords.length < qWords.length && cWords.every((w) => qWords.includes(w))) {
    return { score: 0.55 + 0.2 * (cWords.length / qWords.length), kind: "words" };
  }
  // Fuzzy: per query word, best similarity to a candidate word (prefixes count).
  if (query.length <= 80 && candidate.length <= 160) {
    let total = 0;
    for (const qw of qWords) {
      let best = 0;
      for (const cw of cWords) {
        let s: number;
        if (cw === qw) s = 1;
        else if (qw.length >= 3 && cw.startsWith(qw)) s = 0.9;
        else if (Math.abs(cw.length - qw.length) > Math.max(2, qw.length / 2)) s = 0;
        else s = similarity(qw, cw);
        if (s > best) best = s;
        if (best === 1) break;
      }
      total += best;
    }
    const avg = total / qWords.length;
    const whole = candidate.length <= 60 ? similarity(query, candidate) : 0;
    const fuzzy = Math.max(avg >= 0.72 ? avg : 0, whole >= 0.72 ? whole : 0);
    if (fuzzy > 0) return { score: 0.66 * fuzzy, kind: "fuzzy" };
  }
  return undefined;
}

const FIELD_WEIGHTS = { label: 1, placeholder: 0.92, description: 0.85, value: 0.75, identifier: 0.6 } as const;
type MatchField = keyof typeof FIELD_WEIGHTS;

function bestFieldScore(query: string, fields: [MatchField, string | undefined][]): { score: number; kind: MatchKind; field: MatchField } | undefined {
  let best: { score: number; kind: MatchKind; field: MatchField } | undefined;
  for (const [field, raw] of fields) {
    if (raw === undefined || raw === "") continue;
    const cand = normalizeForMatch(raw.length > 300 ? raw.slice(0, 300) : raw);
    const s = scoreText(query, cand);
    if (s === undefined) continue;
    const weighted = s.score * FIELD_WEIGHTS[field];
    if (best === undefined || weighted > best.score) best = { score: weighted, kind: s.kind, field };
  }
  return best;
}

/* ------------------------------------------------------------------ */
/* Generic ranking                                                      */
/* ------------------------------------------------------------------ */

interface Candidate {
  ref: string;
  role: string;
  name: string | undefined;
  rect: Rect;
  interactive: boolean;
  textInput: boolean;
  staticText: boolean;
  enabled: boolean;
  fields: [MatchField, string | undefined][];
  /** Controls this text labels (for `label_for` mapping). */
  labelFor?: () => Candidate | undefined;
}

function rankCandidates(cands: Iterable<Candidate>, query: ElementQuery, source: "ax" | "dom", nearRect: Rect | undefined): ElementMatch[] {
  const qText = query.text !== undefined ? normalizeForMatch(query.text) : "";
  const roles = query.role !== undefined && query.role.trim() !== "" ? expandRoleQuery(query.role) : undefined;
  const minScore = query.minScore ?? 0.45;
  const limit = query.limit ?? 5;
  const out = new Map<string, ElementMatch>();

  const consider = (c: Candidate, base: number, kind: MatchKind, field: MatchField | undefined): void => {
    if (query.enabledOnly === true && !c.enabled) return;
    let score = base;
    if (roles !== undefined && !roleMatches(c.role, roles)) score *= 0.6;
    if (c.interactive) score += 0.05;
    if (!c.enabled) score -= 0.1;
    if (isEmptyRect(c.rect)) score -= 0.05;
    if (nearRect !== undefined && !isEmptyRect(c.rect)) score += 0.1 / (1 + centerDistance(c.rect, nearRect) / 300);
    score = Math.max(0, Math.min(1, score));
    if (score < minScore) return;
    const prev = out.get(c.ref);
    if (prev === undefined || prev.score < score) out.set(c.ref, { ref: c.ref, source, score, role: c.role, name: c.name, matchedField: field, matchKind: kind });
  };

  for (const c of cands) {
    if (qText === "") {
      if (roles !== undefined && roleMatches(c.role, roles) && (!query.interactiveOnly || c.interactive)) consider(c, 0.6, "role", undefined);
      continue;
    }
    const best = bestFieldScore(qText, c.fields);
    if (best === undefined) continue;
    if (c.staticText && !c.interactive) {
      // A caption: map to the control it labels when the caller wants a control.
      const target = c.labelFor?.();
      if (target !== undefined) consider(target, best.score * 0.92, "label_for", "label");
      if (query.interactiveOnly === true) continue;
      consider(c, best.score * 0.9, best.kind, best.field);
      continue;
    }
    if (query.interactiveOnly === true && !c.interactive) continue;
    consider(c, best.score, best.kind, best.field);
  }
  return [...out.values()].sort((a, b) => b.score - a.score).slice(0, limit);
}

/* ------------------------------------------------------------------ */
/* AX                                                                   */
/* ------------------------------------------------------------------ */

/** Text of up to three static-text descendants (depth ≤ 3), for unnamed rows/buttons/cells. */
function contentText(node: AXNode): string | undefined {
  const parts: string[] = [];
  const visit = (n: AXNode, depth: number): void => {
    for (const c of n.children) {
      if (parts.length >= 3) return;
      if (isAxTextRole(c.role)) {
        const t = c.value ?? c.label;
        if (t !== undefined && t.trim() !== "" && !axValueHidden(c)) parts.push(t);
      } else if (depth < 3) visit(c, depth + 1);
    }
  };
  visit(node, 1);
  return parts.length > 0 ? parts.join(" ") : undefined;
}

/** Controls that commonly carry a separate static-text caption. */
function isCaptionedControl(node: AXNode): boolean {
  return isAxTextInput(node) || node.role === "AXPopUpButton" || node.role === "AXComboBox" || node.role === "AXCheckBox" || node.role === "AXSlider";
}

function axCandidate(tree: AxTree, node: AXNode): Candidate {
  const hidden = axValueHidden(node);
  const staticText = isAxTextRole(node.role);
  const interactive = isAxInteractive(node);
  const ownLabel = node.label ?? (staticText ? node.value : undefined);
  const label = ownLabel ?? (interactive && node.description === undefined && node.children.length > 0 ? contentText(node) : undefined);
  const fields: [MatchField, string | undefined][] = [
    ["label", label],
    ["placeholder", node.placeholder],
    ["description", node.description],
    ["value", hidden || staticText ? undefined : node.value],
    ["identifier", node.identifier],
  ];
  return {
    ref: node.ref,
    role: axShortRole(node.role, node.subrole),
    name: label ?? node.description,
    rect: node.frame,
    interactive,
    textInput: isAxTextInput(node),
    staticText,
    enabled: node.enabled,
    fields,
    labelFor: staticText
      ? () => {
          const parent = tree.parentOf(node.ref);
          if (parent === undefined) return undefined;
          const i = parent.children.indexOf(node);
          for (let j = i + 1; j < Math.min(parent.children.length, i + 3); j++) {
            const sib = parent.children[j]!;
            if (isCaptionedControl(sib) && centerDistance(sib.frame, node.frame) < 500) return axCandidate(tree, sib);
          }
          return undefined;
        }
      : undefined,
  };
}

function resolveNear(near: string | Point | undefined, getRect: (ref: string) => Rect | undefined): Rect | undefined {
  if (near === undefined) return undefined;
  if (typeof near === "string") return getRect(near);
  return { x: near.x, y: near.y, w: 0.001, h: 0.001 };
}

/** Find AX elements matching a query, best first. */
export function findAxElements(tree: AxTree, query: ElementQuery): ElementMatch[] {
  const nearRect = resolveNear(query.near, (ref) => tree.get(ref)?.frame);
  const cands = (function* () {
    for (const node of tree.nodes()) yield axCandidate(tree, node);
  })();
  return rankCandidates(cands, query, "ax", nearRect);
}

/* ------------------------------------------------------------------ */
/* DOM                                                                  */
/* ------------------------------------------------------------------ */

function domCandidate(tree: DomTree, node: DomNode): Candidate {
  const hidden = domValueHidden(node);
  const interactive = isDomInteractive(node);
  const staticText = !interactive && (node.tag.toLowerCase() === "label" || node.children.length === 0);
  return {
    ref: node.ref,
    role: domShortRole(node),
    name: node.name,
    rect: node.rect,
    interactive,
    textInput: isDomTextInput(node),
    staticText,
    enabled: node.disabled !== true,
    fields: [
      ["label", node.name],
      ["value", hidden ? undefined : node.value],
    ],
    labelFor: staticText
      ? () => {
          const parent = tree.parentOf(node.ref);
          if (parent === undefined) return undefined;
          const i = parent.children.indexOf(node);
          for (let j = i + 1; j < Math.min(parent.children.length, i + 3); j++) {
            const sib = parent.children[j]!;
            if (isDomInteractive(sib)) return domCandidate(tree, sib);
          }
          // A <label> wrapping its control.
          const inner = node.children.find((c) => isDomInteractive(c));
          return inner !== undefined ? domCandidate(tree, inner) : undefined;
        }
      : undefined,
  };
}

/** Find DOM elements matching a query, best first. */
export function findDomElements(tree: DomTree, query: ElementQuery): ElementMatch[] {
  const nearRect = resolveNear(query.near, (ref) => tree.get(ref)?.rect);
  const cands = (function* () {
    for (const node of tree.nodes()) yield domCandidate(tree, node);
  })();
  return rankCandidates(cands, query, "dom", nearRect);
}

/* ------------------------------------------------------------------ */
/* Hit testing                                                          */
/* ------------------------------------------------------------------ */

/** Deepest AX node containing a point, preferring interactive elements. */
export function hitTestAx(tree: AxTree, point: Point): AXNode | undefined {
  let best: AXNode | undefined;
  let bestInteractive: AXNode | undefined;
  const visit = (node: AXNode): void => {
    const f = node.frame;
    const inside = !isEmptyRect(f) && point.x >= f.x && point.x <= f.x + f.w && point.y >= f.y && point.y <= f.y + f.h;
    if (inside) {
      best = node;
      if (isAxInteractive(node)) bestInteractive = node;
    }
    // Containers with zero frames can still hold visible children.
    if (inside || isEmptyRect(f)) for (const c of node.children) visit(c);
  };
  visit(tree.root);
  return bestInteractive ?? best;
}

/* ------------------------------------------------------------------ */
/* Ref stability                                                        */
/* ------------------------------------------------------------------ */

/**
 * Identity key of an AX element independent of its ref: role, subrole,
 * identifier, normalised label and parent role/label. Returns undefined for
 * anonymous elements (no label, description or identifier).
 */
export function axFingerprint(node: AXNode, parent: AXNode | undefined): string | undefined {
  const name = node.identifier ?? node.label ?? node.description ?? (isAxTextRole(node.role) ? node.value : undefined);
  if (name === undefined || name.trim() === "") return undefined;
  const parentKey = parent === undefined ? "" : `${parent.role}:${normalizeForMatch(parent.label ?? parent.identifier ?? "")}`;
  return `${node.role}|${node.subrole ?? ""}|${node.identifier ?? ""}|${normalizeForMatch(node.label ?? node.description ?? "")}|${parentKey}`;
}

/**
 * Map refs of `prev` that no longer exist in `next` to the ref the same
 * element has in `next`, matched by {@link axFingerprint} (nearest frame
 * wins among equals). Used to keep planner/recipe refs working when the
 * client re-allocated refs (e.g. after an app relaunch).
 */
export function remapAxRefs(prev: AxTree, next: AxTree): Map<string, string> {
  const fresh = new Map<string, AXNode[]>();
  for (const node of next.nodes()) {
    if (prev.has(node.ref)) continue;
    const key = axFingerprint(node, next.parentOf(node.ref));
    if (key === undefined) continue;
    const list = fresh.get(key);
    if (list === undefined) fresh.set(key, [node]);
    else list.push(node);
  }
  const out = new Map<string, string>();
  if (fresh.size === 0) return out;
  const used = new Set<string>();
  for (const node of prev.nodes()) {
    if (next.has(node.ref)) continue;
    const key = axFingerprint(node, prev.parentOf(node.ref));
    if (key === undefined) continue;
    const list = fresh.get(key);
    if (list === undefined) continue;
    let best: AXNode | undefined;
    let bestD = Number.POSITIVE_INFINITY;
    const c = rectCenter(node.frame);
    for (const cand of list) {
      if (used.has(cand.ref)) continue;
      const cc = rectCenter(cand.frame);
      const d = Math.hypot(cc.x - c.x, cc.y - c.y);
      if (d < bestD) {
        bestD = d;
        best = cand;
      }
    }
    if (best !== undefined) {
      out.set(node.ref, best.ref);
      used.add(best.ref);
    }
  }
  return out;
}
