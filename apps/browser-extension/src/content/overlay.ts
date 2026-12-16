/**
 * Teaching-mode overlay (FR-15) drawn inside the page: highlights, pointers
 * and captions anchored to DOM refs. Everything lives in a closed shadow root
 * on a dedicated host element so page CSS/JS cannot restyle, read or click it
 * (`pointer-events: none` throughout). Text is set with `textContent` only.
 */
import type { OverlayAnchor, OverlayItem, Rect } from "@freefall/protocol";

/** Tag name of the overlay host element. */
export const OVERLAY_HOST_TAG = "freefall-overlay";

/** Resolves an anchor to a rect in the document's viewport coordinates, or `undefined` if it cannot be drawn here. */
export type AnchorResolver = (anchor: OverlayAnchor) => Rect | undefined;

/** Outcome of {@link TeachingOverlay.show}. */
export interface OverlayShowResult {
  rendered: number;
  skipped: number;
}

const STYLE = `
:host { all: initial; }
.layer { position: fixed; inset: 0; pointer-events: none; z-index: 2147483647; font: 500 14px/1.35 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
.item { position: fixed; pointer-events: none; box-sizing: border-box; }
.highlight { border: 3px solid #ff6a00; border-radius: 6px; box-shadow: 0 0 0 4px rgba(255, 106, 0, 0.25); }
.highlight.circle { border-radius: 50%; }
.label, .caption { position: fixed; max-width: 360px; padding: 6px 10px; border-radius: 8px; background: #111; color: #fff; box-shadow: 0 4px 16px rgba(0,0,0,.3); white-space: pre-wrap; overflow-wrap: anywhere; }
.caption { max-width: min(560px, 90vw); font-size: 15px; }
.pointer { width: 36px; height: 36px; }
.hidden { display: none; }
@media (prefers-reduced-motion: no-preference) {
  .highlight { animation: pulse 1.6s ease-in-out infinite; }
  @keyframes pulse { 50% { box-shadow: 0 0 0 9px rgba(255, 106, 0, 0.12); } }
}
@media (forced-colors: active) {
  .highlight { border-color: Highlight; }
  .label, .caption { border: 2px solid CanvasText; }
}
`;

const POINTER_SVG_PATH = "M2 2 L30 14 L18 18 L14 30 Z";

interface RenderedItem {
  item: OverlayItem;
  elements: HTMLElement[];
}

interface Group {
  container: HTMLElement;
  items: RenderedItem[];
  timer?: ReturnType<typeof setTimeout>;
}

/** Draws and keeps teaching overlays positioned while the page scrolls or changes. */
export class TeachingOverlay {
  readonly #doc: Document;
  readonly #resolve: AnchorResolver;
  readonly #groups = new Map<string, Group>();
  /** Every host and shadow root ever created (removal records arrive after teardown). */
  readonly #ownNodes = new WeakSet<Node>();
  #host: HTMLElement | undefined;
  #layer: HTMLElement | undefined;
  #frame: { raf: true; id: number } | { raf: false; id: ReturnType<typeof setTimeout> } | undefined;

  constructor(doc: Document, resolveAnchor: AnchorResolver) {
    this.#doc = doc;
    this.#resolve = resolveAnchor;
  }

  /** Number of overlay groups currently shown. */
  get groupCount(): number {
    return this.#groups.size;
  }

  /** True for the overlay host and anything inside its shadow root. */
  isOverlayNode(node: Node): boolean {
    return this.#ownNodes.has(node) || this.#ownNodes.has(node.getRootNode());
  }

  /** Shows (or replaces) the overlay group `overlayId`. */
  show(overlayId: string, items: readonly OverlayItem[], ttlMs?: number): OverlayShowResult {
    this.clear(overlayId);
    const layer = this.#ensureLayer();
    const container = this.#doc.createElement("div");
    container.dataset.overlayId = overlayId;
    layer.append(container);

    const group: Group = { container, items: [] };
    let skipped = 0;
    for (const item of items) {
      const rendered = this.#renderItem(item);
      if (rendered === undefined) {
        skipped++;
        continue;
      }
      container.append(...rendered.elements);
      group.items.push(rendered);
    }
    if (ttlMs !== undefined) group.timer = setTimeout(() => this.clear(overlayId), ttlMs);
    this.#groups.set(overlayId, group);
    this.layout();
    this.#scheduleFrame();
    return { rendered: group.items.length, skipped };
  }

  /** Clears one group, or all groups when `overlayId` is omitted. */
  clear(overlayId?: string): void {
    const ids = overlayId === undefined ? [...this.#groups.keys()] : [overlayId];
    for (const id of ids) {
      const group = this.#groups.get(id);
      if (group === undefined) continue;
      if (group.timer !== undefined) clearTimeout(group.timer);
      group.container.remove();
      this.#groups.delete(id);
    }
    if (this.#groups.size === 0) this.#teardown();
  }

  /** Repositions every item against the current anchor rects. */
  layout(): void {
    const win = this.#doc.defaultView;
    const vw = win?.innerWidth ?? 0;
    const vh = win?.innerHeight ?? 0;
    for (const group of this.#groups.values()) {
      for (const rendered of group.items) this.#position(rendered, vw, vh);
    }
  }

  /** Removes all overlays and the host element. */
  destroy(): void {
    this.clear();
  }

  #ensureLayer(): HTMLElement {
    if (this.#layer !== undefined && this.#host?.isConnected) return this.#layer;
    const host = this.#doc.createElement(OVERLAY_HOST_TAG);
    host.setAttribute("aria-live", "polite");
    host.style.setProperty("all", "initial", "important");
    host.style.setProperty("position", "fixed", "important");
    host.style.setProperty("inset", "0", "important");
    host.style.setProperty("pointer-events", "none", "important");
    host.style.setProperty("z-index", "2147483647", "important");
    const shadow = host.attachShadow({ mode: "closed" });
    const style = this.#doc.createElement("style");
    style.textContent = STYLE;
    const layer = this.#doc.createElement("div");
    layer.className = "layer";
    shadow.append(style, layer);
    (this.#doc.documentElement ?? this.#doc.body).append(host);
    this.#ownNodes.add(host);
    this.#ownNodes.add(shadow);
    this.#host = host;
    this.#layer = layer;
    return layer;
  }

  #teardown(): void {
    this.#cancelFrame();
    this.#host?.remove();
    this.#host = undefined;
    this.#layer = undefined;
  }

  #div(className: string, text?: string): HTMLElement {
    const el = this.#doc.createElement("div");
    el.className = `item ${className}`;
    if (text !== undefined) el.textContent = text;
    return el;
  }

  #renderItem(item: OverlayItem): RenderedItem | undefined {
    switch (item.type) {
      case "highlight": {
        if (!this.#canResolve(item.anchor)) return undefined;
        const box = this.#div(`highlight${item.shape === "circle" ? " circle" : ""}`);
        const elements = [box];
        if (item.label !== undefined) elements.push(this.#div("label", item.label));
        return { item, elements };
      }
      case "pointer": {
        if (!this.#canResolve(item.anchor)) return undefined;
        const pointer = this.#div("pointer");
        const svgNs = "http://www.w3.org/2000/svg";
        const svg = this.#doc.createElementNS(svgNs, "svg");
        svg.setAttribute("viewBox", "0 0 32 32");
        svg.setAttribute("width", "36");
        svg.setAttribute("height", "36");
        svg.setAttribute("aria-hidden", "true");
        const path = this.#doc.createElementNS(svgNs, "path");
        path.setAttribute("d", POINTER_SVG_PATH);
        path.setAttribute("fill", "#ff6a00");
        path.setAttribute("stroke", "#fff");
        path.setAttribute("stroke-width", "2");
        svg.append(path);
        pointer.append(svg);
        const elements = [pointer];
        if (item.label !== undefined) elements.push(this.#div("label", item.label));
        return { item, elements };
      }
      case "caption": {
        if (item.anchor !== undefined && !this.#canResolve(item.anchor)) return undefined;
        const caption = this.#div("caption", item.text);
        caption.setAttribute("role", "status");
        return { item, elements: [caption] };
      }
    }
  }

  #canResolve(anchor: OverlayAnchor): boolean {
    return this.#resolve(anchor) !== undefined;
  }

  #position(rendered: RenderedItem, vw: number, vh: number): void {
    const { item, elements } = rendered;
    const anchor = "anchor" in item ? item.anchor : undefined;
    const rect = anchor !== undefined ? this.#resolve(anchor) : undefined;
    const hide = anchor !== undefined && rect === undefined;
    for (const el of elements) el.classList.toggle("hidden", hide);
    if (hide) return;

    const place = (el: HTMLElement, x: number, y: number): void => {
      el.style.left = `${Math.round(x)}px`;
      el.style.top = `${Math.round(y)}px`;
    };
    const [first, label] = elements;
    if (first === undefined) return;
    switch (item.type) {
      case "highlight": {
        const r = rect as Rect;
        const pad = 4;
        place(first, r.x - pad, r.y - pad);
        first.style.width = `${Math.round(r.w + pad * 2)}px`;
        first.style.height = `${Math.round(r.h + pad * 2)}px`;
        if (label) place(label, r.x - pad, r.y - pad - 34 < 0 ? r.y + r.h + pad + 6 : r.y - pad - 34);
        break;
      }
      case "pointer": {
        const r = rect as Rect;
        const cx = r.x + r.w / 2;
        const cy = r.y + r.h / 2;
        place(first, cx, cy);
        if (label) place(label, cx + 30, cy + 30);
        break;
      }
      case "caption": {
        const width = Math.min(560, vw * 0.9);
        if (rect === undefined || item.position === "top" || item.position === "bottom") {
          place(first, (vw - width) / 2, item.position === "bottom" ? vh - 80 : 16);
          first.style.width = `${Math.round(width)}px`;
        } else {
          const below = rect.y + rect.h + 10;
          place(first, Math.max(8, Math.min(rect.x, vw - 368)), below + 60 > vh ? Math.max(8, rect.y - 60) : below);
        }
        break;
      }
    }
  }

  #scheduleFrame(): void {
    if (this.#frame !== undefined || this.#groups.size === 0) return;
    const win = this.#doc.defaultView;
    const tick = (): void => {
      this.#frame = undefined;
      if (this.#groups.size === 0) return;
      this.layout();
      this.#scheduleFrame();
    };
    this.#frame =
      typeof win?.requestAnimationFrame === "function"
        ? { raf: true, id: win.requestAnimationFrame(tick) }
        : { raf: false, id: setTimeout(tick, 100) };
  }

  #cancelFrame(): void {
    if (this.#frame === undefined) return;
    const win = this.#doc.defaultView;
    if (this.#frame.raf) win?.cancelAnimationFrame(this.#frame.id);
    else clearTimeout(this.#frame.id);
    this.#frame = undefined;
  }
}
