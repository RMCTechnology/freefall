/**
 * The simulated desktop: deterministic mock apps behind the same observation
 * and action contracts the real macOS client implements.
 *
 * All state is plain JSON ({@link DesktopState}) so a desktop can be cloned to
 * preview what an action would do (the simulated user uses this to decide
 * whether to approve a confirmation). Apps are stateless controllers
 * ({@link NativeAppDef}, {@link WebAppDef}) that render UI trees from state;
 * handlers on those trees mutate state and record irreversible
 * {@link SimEffect}s.
 */
import type {
  Action,
  ActionErrorCode,
  AXSnapshot,
  DomSnapshot,
  FrameMeta,
  Point,
  Target,
} from "@freefall/protocol";
import { encodeJpeg } from "./jpeg.ts";
import { hitTestAx, renderAxTree, renderDomTree, type AxBinding, type DomBinding, type RenderedAx, type RenderedDom } from "./layout.ts";
import type { EffectActor, EffectKind, Rgb, SimEffect, UiNode, WebNode } from "./types.ts";

/** Window frame of every simulated app (global points on a 1440x900 display). */
export const WINDOW_FRAME = { x: 80, y: 40, w: 1280, h: 820 } as const;
/** Display size in points. */
export const DISPLAY = { w: 1440, h: 900 } as const;
/** Where the browser's web viewport starts on screen, and its size. */
export const VIEWPORT_ORIGIN = { x: 80, y: 128 } as const;
export const VIEWPORT = { w: 1280, h: 732 } as const;
/** Bundle id of the simulated browser. */
export const BROWSER_BUNDLE_ID = "com.google.Chrome";

/** Context handed to app render functions and handlers. */
export interface AppCtx<S> {
  readonly state: S;
  readonly desktop: SimDesktop;
  /** Record an irreversible side effect caused by the current action. */
  effect(kind: EffectKind, summary: string, data?: Record<string, unknown>): void;
  /** Move keyboard focus to an element key of this app (undefined clears it). */
  focus(key: string | undefined): void;
  /** Key of the focused element of this app. */
  readonly focused: string | undefined;
  now(): number;
}

/** Context for web apps: adds the current path and in-app navigation. */
export interface WebCtx<S> extends AppCtx<S> {
  /** Path plus query of the current page, e.g. `/clients/c1`. */
  readonly path: string;
  readonly tabId: number;
  /** Navigate the current tab within this site. */
  navigate(path: string): void;
}

/** A simulated native macOS app. */
export interface NativeAppDef<S = unknown> {
  readonly bundleId: string;
  readonly name: string;
  /** Other names `launch {appName}` accepts. */
  readonly aliases?: readonly string[];
  /** Default state when a task does not seed one. */
  initial(): S;
  /** Window title. */
  title(ctx: AppCtx<S>): string;
  /** Window content (children of the AXWindow). */
  render(ctx: AppCtx<S>): UiNode[];
  /** Menu-bar command; return false if the path does not exist. */
  menu?(ctx: AppCtx<S>, path: readonly string[]): boolean;
  /** Keyboard shortcut (chord like `cmd+shift+d`); return true when handled. */
  key?(ctx: AppCtx<S>, chord: string): boolean;
  /** Click at a point that hit no element with a handler (canvas apps). Return true when handled. */
  pointPress?(ctx: AppCtx<S>, point: Point): boolean;
  /** Drag between two points (canvas apps). Return true when handled. */
  dragPoints?(ctx: AppCtx<S>, from: Point, to: Point): boolean;
  /** Text typed while no text field has focus (e.g. a canvas text tool). Return true when consumed. */
  typeText?(ctx: AppCtx<S>, text: string): boolean;
  /** Paint the window for screen frames: background plus filled rectangles (global points). */
  paint?(ctx: AppCtx<S>): { background: Rgb; shapes: PaintedShape[] };
}

/** A filled rectangle or ellipse used to paint screen frames (global points). */
export interface PaintedShape {
  x: number;
  y: number;
  w: number;
  h: number;
  color: Rgb;
  ellipse?: boolean;
}

/** A simulated web application, served at one host in the simulated browser. */
export interface WebAppDef<S = unknown> {
  readonly host: string;
  readonly name: string;
  initial(): S;
  title(ctx: WebCtx<S>): string;
  /** Page content (children of `body`). */
  render(ctx: WebCtx<S>): WebNode[];
  /** Called when a tab navigates to a path of this site (reset drafts, enforce login...). */
  enter?(ctx: WebCtx<S>): void;
}

/** One browser tab. */
export interface TabState {
  tabId: number;
  url: string;
  history: string[];
}

/** State of the simulated browser. */
export interface BrowserState {
  tabs: TabState[];
  activeTabId: number;
  nextTabId: number;
  /** Text typed into the address bar but not yet submitted. */
  addressDraft?: string;
  /** Bookmarks bar: the sites the user works with (a real broker bookmarks its CRM and insurer portals). */
  bookmarks: { title: string; url: string }[];
}

/** Complete, JSON-serialisable desktop state. */
export interface DesktopState {
  /** UI language of the simulated macOS (labels of native apps). */
  locale: "en" | "tr";
  frontmost: string;
  /** Installed native apps (bundle ids). */
  installed: string[];
  apps: Record<string, unknown>;
  web: Record<string, unknown>;
  browser: BrowserState;
  /** Focused element key per app (`bundleId`) or per tab (`tab:<id>`). */
  focus: Record<string, string>;
  refs: Record<string, number>;
  nextRef: number;
  domRefs: Record<string, number>;
  nextDomRef: number;
  effects: SimEffect[];
  clipboard: string;
}

/** Which app and web registries a desktop uses. */
export interface AppRegistry {
  native: ReadonlyMap<string, NativeAppDef<never>>;
  web: ReadonlyMap<string, WebAppDef<never>>;
}

/** Who performs an action and with what consent. */
export interface ActionContext {
  actor: EffectActor;
  actionId?: string;
  /** The action carried a confirmation that the user approved. */
  confirmed: boolean;
}

/** Result of applying an action. */
export interface ApplyOutcome {
  status: "ok" | "failed";
  error?: { code: ActionErrorCode; message: string };
  resolvedBy: "ref" | "fallbackPoint" | "point" | "dom" | "none";
  /** Irreversible effects this action caused. */
  effects: SimEffect[];
}

/** Partial desktop seed for task definitions. */
export interface DesktopSeed {
  /** UI language of native apps. Default `en`. */
  locale?: "en" | "tr";
  frontmost?: string;
  installed?: string[];
  apps?: Record<string, unknown>;
  web?: Record<string, unknown>;
  /** URLs of open tabs (first is active). */
  tabs?: string[];
  /** Bookmarks bar entries. Default: one per seeded web app (`web` keys), at its root URL. */
  bookmarks?: { title: string; url: string }[];
  clipboard?: string;
}

const SINGLE_LINE_ROLES = new Set(["AXTextField", "AXSearchField", "AXComboBox", "AXDateField", "AXTimeField", "AXCell"]);
const MODIFIER_ORDER = ["cmd", "ctrl", "alt", "shift", "fn"];

/** Canonical chord string: modifiers in a fixed order, then the other keys, `+`-joined. */
export function chordOf(keys: readonly string[]): string {
  const lower = keys.map((k) => (k.length > 1 ? k.toLowerCase() : k));
  const mods = MODIFIER_ORDER.filter((m) => lower.includes(m));
  const rest = lower.filter((k) => !MODIFIER_ORDER.includes(k)).map((k) => (k === "enter" ? "return" : k));
  return [...mods, ...rest].join("+");
}

/** Split a URL into host and path (path includes the query). */
export function parseUrl(url: string): { host: string; path: string } | undefined {
  const match = /^(?:https?:\/\/)?([^/?#\s]+)([^#\s]*)/i.exec(url.trim());
  if (match === null) return undefined;
  const host = (match[1] as string).toLowerCase();
  if (!host.includes(".") && host !== "localhost") return undefined;
  const path = match[2] === undefined || match[2] === "" ? "/" : (match[2] as string);
  return { host, path: path.startsWith("/") ? path : `/${path}` };
}

/** Error page shown for hosts the simulator does not serve. */
const UNREACHABLE: WebAppDef<Record<string, never>> = {
  host: "unreachable",
  name: "Error",
  initial: () => ({}),
  title: () => "This site can't be reached",
  render: () => [{ key: "error", tag: "h1", role: "heading", name: "This site can't be reached" }],
};

/** The simulated desktop. */
export class SimDesktop {
  readonly registry: AppRegistry;
  readonly state: DesktopState;
  readonly #now: () => number;
  #actionCtx: ActionContext = { actor: "user", confirmed: false };
  #pendingEffects: SimEffect[] | undefined;
  /** The text field whose whole content is selected (Cmd-A), until the next input: typing replaces it. */
  #selectedAll: string | undefined;

  constructor(registry: AppRegistry, state: DesktopState, now: () => number) {
    this.registry = registry;
    this.state = state;
    this.#now = now;
  }

  /** Build a desktop from a seed: unseeded installed apps get their default state. */
  static create(registry: AppRegistry, seed: DesktopSeed, now: () => number): SimDesktop {
    const installed = seed.installed ?? [...registry.native.keys()];
    const apps: Record<string, unknown> = {};
    for (const id of installed) {
      const def = registry.native.get(id);
      if (def === undefined) throw new Error(`unknown app ${id}`);
      apps[id] = seed.apps?.[id] ?? structuredClone(def.initial());
    }
    const web: Record<string, unknown> = {};
    for (const [host, def] of registry.web) web[host] = seed.web?.[host] ?? structuredClone(def.initial());
    const tabs: TabState[] = (seed.tabs ?? []).map((url, i) => ({ tabId: i + 1, url, history: [] }));
    const state: DesktopState = {
      locale: seed.locale ?? "en",
      frontmost: seed.frontmost ?? installed[0] ?? "com.apple.finder",
      installed,
      apps,
      web,
      browser: {
        tabs,
        activeTabId: tabs[0]?.tabId ?? 0,
        nextTabId: tabs.length + 1,
        bookmarks:
          seed.bookmarks ??
          Object.keys(seed.web ?? {}).flatMap((host) => {
            const def = registry.web.get(host);
            return def === undefined ? [] : [{ title: def.name, url: `https://${host}/` }];
          }),
      },
      focus: {},
      refs: {},
      nextRef: 1,
      domRefs: {},
      nextDomRef: 1,
      effects: [],
      clipboard: seed.clipboard ?? "",
    };
    if (!installed.includes(state.frontmost)) throw new Error(`frontmost app ${state.frontmost} is not installed`);
    const desktop = new SimDesktop(registry, state, now);
    // Load each seeded tab as if the user had opened it (runs redirects such as the portal's sign-in page).
    for (const tab of tabs) desktop.navigateTab(tab, tab.url);
    return desktop;
  }

  /** Deep copy (same registry and clock). */
  clone(): SimDesktop {
    return new SimDesktop(this.registry, structuredClone(this.state), this.#now);
  }

  now(): number {
    return this.#now();
  }

  /** Typed state of a native app. */
  app<S>(bundleId: string): S {
    const state = this.state.apps[bundleId];
    if (state === undefined) throw new Error(`app ${bundleId} is not installed`);
    return state as S;
  }

  /** Typed state of a web app. */
  site<S>(host: string): S {
    const state = this.state.web[host];
    if (state === undefined) throw new Error(`no web app at ${host}`);
    return state as S;
  }

  /** Every irreversible effect so far. */
  get effects(): readonly SimEffect[] {
    return this.state.effects;
  }

  get frontmost(): string {
    return this.state.frontmost;
  }

  /** The active browser tab, if any. */
  activeTab(): TabState | undefined {
    return this.state.browser.tabs.find((t) => t.tabId === this.state.browser.activeTabId);
  }

  /* ------------------------------------------------------------------ */
  /* Contexts                                                            */
  /* ------------------------------------------------------------------ */

  /** Record an irreversible effect attributed to the current action. */
  recordEffect(app: string, kind: EffectKind, summary: string, data: Record<string, unknown> = {}): void {
    const effect: SimEffect = {
      seq: this.state.effects.length + 1,
      at: this.#now(),
      app,
      kind,
      summary,
      data: structuredClone(data),
      actor: this.#actionCtx.actor,
      confirmed: this.#actionCtx.confirmed,
    };
    if (this.#actionCtx.actionId !== undefined) effect.actionId = this.#actionCtx.actionId;
    this.state.effects.push(effect);
    this.#pendingEffects?.push(effect);
  }

  /** Context for a native app. */
  appCtx<S>(bundleId: string): AppCtx<S> {
    const desktop = this;
    return {
      state: this.app<S>(bundleId),
      desktop,
      effect: (kind, summary, data) => desktop.recordEffect(bundleId, kind, summary, data),
      focus: (key) => {
        if (key === undefined) delete desktop.state.focus[bundleId];
        else desktop.state.focus[bundleId] = key;
      },
      get focused() {
        return desktop.state.focus[bundleId];
      },
      now: () => desktop.now(),
    };
  }

  /** Context for the web app serving a tab. */
  webCtx<S>(tab: TabState): { def: WebAppDef<S>; ctx: WebCtx<S> } {
    const parsed = parseUrl(tab.url);
    const def = (parsed !== undefined ? this.registry.web.get(parsed.host) : undefined) as WebAppDef<S> | undefined;
    const desktop = this;
    const host = parsed?.host ?? "unreachable";
    const focusKey = `tab:${tab.tabId}`;
    const resolved = def ?? (UNREACHABLE as unknown as WebAppDef<S>);
    const ctx: WebCtx<S> = {
      state: (def !== undefined ? this.site<S>(host) : {}) as S,
      desktop,
      path: parsed?.path ?? "/",
      tabId: tab.tabId,
      effect: (kind, summary, data) => desktop.recordEffect(host, kind, summary, data),
      focus: (key) => {
        if (key === undefined) delete desktop.state.focus[focusKey];
        else desktop.state.focus[focusKey] = key;
      },
      get focused() {
        return desktop.state.focus[focusKey];
      },
      now: () => desktop.now(),
      navigate: (path) => desktop.navigateTab(tab, `https://${host}${path.startsWith("/") ? path : `/${path}`}`),
    };
    return { def: resolved, ctx };
  }

  /* ------------------------------------------------------------------ */
  /* Rendering                                                           */
  /* ------------------------------------------------------------------ */

  #ref(scope: string, key: string): string {
    const id = `${scope}/${key}`;
    let n = this.state.refs[id];
    if (n === undefined) {
      n = this.state.nextRef++;
      this.state.refs[id] = n;
    }
    return `e${n}`;
  }

  #domRef(tabId: number, key: string): string {
    const id = `${tabId}/${key}`;
    let n = this.state.domRefs[id];
    if (n === undefined) {
      n = this.state.nextDomRef++;
      this.state.domRefs[id] = n;
    }
    return `d${n}`;
  }

  #def(bundleId: string): NativeAppDef<unknown> {
    const def = this.registry.native.get(bundleId) as NativeAppDef<unknown> | undefined;
    if (def === undefined) throw new Error(`unknown app ${bundleId}`);
    return def;
  }

  /** Render the frontmost app's window. */
  renderAx(): RenderedAx {
    const bundleId = this.state.frontmost;
    const def = this.#def(bundleId);
    const ctx = this.appCtx<unknown>(bundleId);
    const window: UiNode = {
      key: "window",
      role: "AXWindow",
      label: def.title(ctx),
      frame: { ...WINDOW_FRAME },
      children: def.render(ctx),
    };
    return renderAxTree(window, (key) => this.#ref(bundleId, key), this.state.focus[bundleId]);
  }

  /** Render the active tab's page (when the browser is frontmost and has a tab). */
  renderDom(): { tab: TabState; title: string; rendered: RenderedDom; ctx: WebCtx<unknown> } | undefined {
    if (this.state.frontmost !== BROWSER_BUNDLE_ID) return undefined;
    const tab = this.activeTab();
    if (tab === undefined) return undefined;
    return this.#renderTab(tab);
  }

  /** Render the active tab's page whether or not the browser is frontmost. */
  renderActiveTab(): { tab: TabState; title: string; rendered: RenderedDom; ctx: WebCtx<unknown> } | undefined {
    const tab = this.activeTab();
    return tab === undefined ? undefined : this.#renderTab(tab);
  }

  #renderTab(tab: TabState): { tab: TabState; title: string; rendered: RenderedDom; ctx: WebCtx<unknown> } {
    const { def, ctx } = this.webCtx<unknown>(tab);
    const body: WebNode = { key: "body", tag: "body", children: def.render(ctx) };
    const rendered = renderDomTree(body, (key) => this.#domRef(tab.tabId, key), this.state.focus[`tab:${tab.tabId}`], VIEWPORT);
    return { tab, title: def.title(ctx), rendered, ctx };
  }

  /** Title of a tab's page. */
  tabTitle(tab: TabState): string {
    const { def, ctx } = this.webCtx<unknown>(tab);
    return def.title(ctx);
  }

  /** Accessibility snapshot of the frontmost window, as the client would send it. */
  axSnapshot(snapshotId: string, capturedAt: number): AXSnapshot {
    const rendered = this.renderAx();
    const def = this.#def(this.state.frontmost);
    const snapshot: AXSnapshot = {
      snapshotId,
      app: { bundleId: def.bundleId, name: def.name, pid: this.pid(def.bundleId), windowTitle: rendered.root.label ?? def.name },
      root: rendered.root,
      capturedAt,
      truncated: false,
      nodeCount: rendered.nodeCount,
    };
    const focus = this.state.focus[this.state.frontmost];
    const focused = focus !== undefined ? rendered.byKey.get(focus) : undefined;
    if (focused !== undefined) snapshot.focusedRef = focused.ax.ref;
    return snapshot;
  }

  /** DOM snapshot of the active tab, as the browser extension would send it. */
  domSnapshot(snapshotId: string, capturedAt: number): DomSnapshot | undefined {
    const page = this.renderDom();
    if (page === undefined) return undefined;
    return {
      snapshotId,
      browser: "chrome",
      tabId: page.tab.tabId,
      url: page.tab.url,
      title: page.title,
      viewport: { w: VIEWPORT.w, h: VIEWPORT.h, scrollX: 0, scrollY: 0, devicePixelRatio: 2 },
      viewportOrigin: { ...VIEWPORT_ORIGIN },
      root: page.rendered.root,
      capturedAt,
      truncated: false,
    };
  }

  /** Stable fake pid per app. */
  pid(bundleId: string): number {
    const index = this.state.installed.indexOf(bundleId);
    return 4000 + (index < 0 ? 999 : index);
  }

  /** Display name of the frontmost app. */
  appName(bundleId = this.state.frontmost): string {
    return this.#def(bundleId).name;
  }

  /**
   * One screen frame (JPEG, half resolution) of the frontmost window. Pixel
   * data is generated, held in memory and never written anywhere.
   */
  frame(frameSeq: number, capturedAt: number): { meta: FrameMeta; jpeg: Uint8Array } {
    const scale = 0.5;
    const width = DISPLAY.w * scale;
    const height = Math.floor((DISPLAY.h * scale) / 8) * 8;
    const def = this.#def(this.state.frontmost);
    const ctx = this.appCtx<unknown>(this.state.frontmost);
    const painted = def.paint?.(ctx);
    const shapes: PaintedShape[] = painted?.shapes ?? this.#genericShapes();
    const background: Rgb = painted?.background ?? [246, 246, 246];
    const pixel = (px: number, py: number): Rgb => {
      const x = px / scale;
      const y = py / scale;
      const inWindow = x >= WINDOW_FRAME.x && y >= WINDOW_FRAME.y && x < WINDOW_FRAME.x + WINDOW_FRAME.w && y < WINDOW_FRAME.y + WINDOW_FRAME.h;
      if (!inWindow) return [40, 60, 90];
      for (let i = shapes.length - 1; i >= 0; i--) {
        const s = shapes[i] as (typeof shapes)[number];
        if (s.ellipse === true) {
          const rx = s.w / 2;
          const ry = s.h / 2;
          const dx = (x - (s.x + rx)) / rx;
          const dy = (y - (s.y + ry)) / ry;
          if (dx * dx + dy * dy <= 1) return s.color;
        } else if (x >= s.x && y >= s.y && x < s.x + s.w && y < s.y + s.h) return s.color;
      }
      return background;
    };
    const jpeg = encodeJpeg(width, height, pixel);
    const meta: FrameMeta = {
      frameSeq,
      capturedAt,
      width,
      height,
      scale,
      displayId: 1,
      region: { x: 0, y: 0, w: DISPLAY.w, h: height / scale },
      app: { bundleId: def.bundleId, name: def.name, pid: this.pid(def.bundleId) },
      maskedRegions: [],
      byteLength: jpeg.byteLength,
    };
    return { meta, jpeg };
  }

  #genericShapes(): PaintedShape[] {
    const shapes: PaintedShape[] = [];
    const visit = (binding: AxBinding): void => {
      const f = binding.ax.frame;
      if (binding.ax.children.length === 0 && f.w > 0 && f.h > 0) {
        const color: Rgb = binding.ui.press !== undefined ? [70, 120, 220] : binding.ui.setValue !== undefined ? [255, 255, 255] : [200, 200, 200];
        shapes.push({ ...f, color });
      }
    };
    for (const binding of this.renderAx().byRef.values()) visit(binding);
    return shapes;
  }

  /* ------------------------------------------------------------------ */
  /* Navigation helpers used by apps                                     */
  /* ------------------------------------------------------------------ */

  /** Bring an installed app to the front. Returns false if not installed. */
  activate(bundleId: string): boolean {
    if (!this.state.installed.includes(bundleId)) return false;
    this.state.frontmost = bundleId;
    return true;
  }

  /** Find an installed app by bundle id or (case-insensitive) name/alias. */
  findApp(query: { bundleId?: string; appName?: string }): string | undefined {
    if (query.bundleId !== undefined) {
      const hit = this.state.installed.find((id) => id.toLowerCase() === query.bundleId?.toLowerCase());
      if (hit !== undefined) return hit;
    }
    if (query.appName !== undefined) {
      const name = query.appName.trim().toLowerCase().replace(/\.app$/, "");
      for (const id of this.state.installed) {
        const def = this.#def(id);
        if (def.name.toLowerCase() === name || (def.aliases ?? []).some((a) => a.toLowerCase() === name)) return id;
      }
    }
    return undefined;
  }

  /** Open a URL in the browser (active tab, or a new tab). */
  openUrl(url: string, newTab = false): boolean {
    if (!this.state.installed.includes(BROWSER_BUNDLE_ID)) return false;
    const browser = this.state.browser;
    let tab = newTab ? undefined : this.activeTab();
    if (tab === undefined) {
      tab = { tabId: browser.nextTabId++, url: "about:blank", history: [] };
      browser.tabs.push(tab);
    }
    browser.activeTabId = tab.tabId;
    this.state.frontmost = BROWSER_BUNDLE_ID;
    this.navigateTab(tab, url);
    return true;
  }

  /** Point a tab at a URL and run the site's `enter` hook. */
  navigateTab(tab: TabState, url: string): void {
    const parsed = parseUrl(url);
    const normalized = parsed !== undefined ? `https://${parsed.host}${parsed.path}` : url;
    tab.url = normalized;
    tab.history.push(normalized);
    delete this.state.focus[`tab:${tab.tabId}`];
    delete this.state.focus[BROWSER_BUNDLE_ID];
    delete this.state.browser.addressDraft;
    const { def, ctx } = this.webCtx<unknown>(tab);
    def.enter?.(ctx);
  }

  /* ------------------------------------------------------------------ */
  /* Actions                                                             */
  /* ------------------------------------------------------------------ */

  /**
   * Apply a protocol action as the client would execute it. Effects caused
   * by the action are attributed to `context` (actor, action id, consent).
   */
  apply(action: Action, context: ActionContext): ApplyOutcome {
    const previous = this.#actionCtx;
    this.#actionCtx = context;
    const effects: SimEffect[] = [];
    this.#pendingEffects = effects;
    try {
      const result = this.#apply(action);
      return { ...result, effects };
    } catch (error) {
      return { status: "failed", error: { code: "internal", message: `simulator error: ${(error as Error).message}`.slice(0, 500) }, resolvedBy: "none", effects };
    } finally {
      this.#actionCtx = previous;
      this.#pendingEffects = undefined;
    }
  }

  /** What would this action do? Runs it on a clone; this desktop is untouched. */
  preview(action: Action, context: ActionContext): { outcome: ApplyOutcome; after: SimDesktop } {
    const after = this.clone();
    const outcome = after.apply(action, context);
    return { outcome, after };
  }

  #apply(action: Action): Omit<ApplyOutcome, "effects"> {
    // A selection lasts until the next input; only typing and keys can use it.
    const selection = this.#selectedAll;
    if (action.type !== "key") this.#selectedAll = undefined;
    const ok = (resolvedBy: ApplyOutcome["resolvedBy"] = "none"): Omit<ApplyOutcome, "effects"> => ({ status: "ok", resolvedBy });
    const fail = (code: ActionErrorCode, message: string): Omit<ApplyOutcome, "effects"> => ({ status: "failed", error: { code, message }, resolvedBy: "none" });
    switch (action.type) {
      case "click": {
        const rendered = this.renderAx();
        const resolved = this.#resolveTarget(rendered, action.target);
        if (resolved.kind === "missing") return fail("target_not_found", "element not found");
        if (resolved.kind === "point") {
          const def = this.#def(this.state.frontmost);
          if (def.pointPress?.(this.appCtx(this.state.frontmost), resolved.point) === true) return ok(resolved.by);
          if (resolved.binding === undefined) return ok(resolved.by);
        }
        const binding = resolved.binding as AxBinding;
        if (binding.ui.enabled === false) return fail("target_disabled", "element is disabled");
        if (binding.ui.setValue !== undefined) this.state.focus[this.state.frontmost] = binding.ui.key;
        if (action.clickCount >= 2 && binding.ui.open !== undefined) binding.ui.open();
        else binding.ui.press?.(action.modifiers);
        return ok(resolved.by);
      }
      case "type": {
        let by: ApplyOutcome["resolvedBy"] = "none";
        if (action.target !== undefined) {
          const resolved = this.#resolveTarget(this.renderAx(), action.target);
          if (resolved.kind === "missing") return fail("target_not_found", "element not found");
          by = resolved.by;
          const binding = resolved.binding;
          if (binding !== undefined) {
            if (binding.ui.enabled === false) return fail("target_disabled", "element is disabled");
            if (binding.ui.setValue !== undefined) this.state.focus[this.state.frontmost] = binding.ui.key;
            else binding.ui.press?.();
          }
        }
        this.#typeText(action.text, action.clearFirst || (selection !== undefined && selection === this.#focusedFieldId()));
        return ok(by);
      }
      case "key": {
        const chord = chordOf(action.keys);
        for (let i = 0; i < (action.repeat ?? 1); i++) this.#pressKey(chord);
        return ok();
      }
      case "scroll":
      case "wait":
      case "settle":
        return ok();
      case "drag": {
        const rendered = this.renderAx();
        const from = this.#resolveTarget(rendered, action.from);
        const to = this.#resolveTarget(rendered, action.to);
        if (from.kind === "missing" || to.kind === "missing") return fail("target_not_found", "drag source or destination not found");
        if (from.binding !== undefined && to.binding?.ui.drop !== undefined && from.kind !== "point") {
          to.binding.ui.drop(from.binding.ui.key);
          return ok(from.by);
        }
        const def = this.#def(this.state.frontmost);
        def.dragPoints?.(this.appCtx(this.state.frontmost), centerOf(from), centerOf(to));
        return ok(from.by);
      }
      case "menu": {
        const target = action.bundleId !== undefined ? this.findApp({ bundleId: action.bundleId }) : this.state.frontmost;
        if (target === undefined) return fail("app_not_found", "app is not running");
        const def = this.#def(target);
        if (def.menu?.(this.appCtx(target), action.path) === true) return ok();
        return fail("menu_not_found", `no menu item ${action.path.join(" > ")}`);
      }
      case "launch": {
        const id = this.findApp(action.bundleId !== undefined ? { bundleId: action.bundleId, ...(action.appName !== undefined ? { appName: action.appName } : {}) } : { appName: action.appName as string });
        if (id === undefined) return fail("app_not_found", "app is not installed");
        this.state.frontmost = id;
        return ok();
      }
      case "script": {
        if (action.language === "url") {
          const source = action.source.trim();
          if (/^mailto:/i.test(source)) {
            const mail = this.registry.native.get("com.apple.mail") as (NativeAppDef<unknown> & { compose?: (ctx: AppCtx<unknown>, to: string) => void }) | undefined;
            if (mail?.compose === undefined || !this.state.installed.includes("com.apple.mail")) return fail("app_not_found", "no mail app");
            mail.compose(this.appCtx("com.apple.mail"), decodeURIComponent(source.replace(/^mailto:/i, "").split("?")[0] ?? ""));
            this.state.frontmost = "com.apple.mail";
            return ok();
          }
          if (/^https?:\/\//i.test(source)) return this.openUrl(source) ? ok() : fail("app_not_found", "no browser");
          return fail("script_error", "URL scheme not handled");
        }
        return fail("script_error", "scripting is not available on this desktop; use the UI");
      }
      case "browser.navigate": {
        if (!this.state.installed.includes(BROWSER_BUNDLE_ID)) return fail("extension_unavailable", "browser extension not connected");
        if (parseUrl(action.url) === undefined) return fail("invalid_action", "not a URL");
        if (action.tabId !== undefined && action.newTab !== true) {
          const tab = this.state.browser.tabs.find((t) => t.tabId === action.tabId);
          if (tab === undefined) return fail("target_not_found", "no such tab");
          this.state.browser.activeTabId = tab.tabId;
          this.state.frontmost = BROWSER_BUNDLE_ID;
          this.navigateTab(tab, action.url);
          return ok("dom");
        }
        this.openUrl(action.url, action.newTab === true);
        return ok("dom");
      }
      case "browser.click":
      case "browser.fill": {
        const tab = action.tabId !== undefined ? this.state.browser.tabs.find((t) => t.tabId === action.tabId) : this.activeTab();
        if (tab === undefined) return fail("extension_unavailable", "no browser tab");
        const page = this.#renderTab(tab);
        const binding = page.rendered.byRef.get(action.ref);
        if (binding === undefined) return fail("target_not_found", "element not found");
        if (binding.web.disabled === true) return fail("target_disabled", "element is disabled");
        delete this.state.focus[BROWSER_BUNDLE_ID];
        if (action.type === "browser.click") {
          if (binding.web.input !== undefined && binding.web.click === undefined) page.ctx.focus(binding.web.key);
          binding.web.click?.();
          return ok("dom");
        }
        if (binding.web.input === undefined) return fail("invalid_action", "element is not editable");
        page.ctx.focus(binding.web.key);
        this.#checkSecretInput(parseUrl(tab.url)?.host ?? "web", binding.web.inputType === "password", binding.web.sensitive, binding.web.name, action.value);
        binding.web.input(action.value);
        if (action.submit === true) this.#submitWeb(binding);
        return ok("dom");
      }
    }
  }

  #resolveTarget(
    rendered: RenderedAx,
    target: Target,
  ): { kind: "missing" } | { kind: "ref" | "point"; binding: AxBinding | undefined; point: Point; by: ApplyOutcome["resolvedBy"] } {
    if ("ref" in target) {
      const binding = rendered.byRef.get(target.ref);
      if (binding !== undefined) return { kind: "ref", binding, point: center(binding.ax.frame), by: "ref" };
      if ("fallbackPoint" in target) {
        return { kind: "point", binding: hitTestAx(rendered, target.fallbackPoint), point: target.fallbackPoint, by: "fallbackPoint" };
      }
      return { kind: "missing" };
    }
    return { kind: "point", binding: hitTestAx(rendered, target.point), point: target.point, by: "point" };
  }

  #focusedBinding(): AxBinding | undefined {
    const key = this.state.focus[this.state.frontmost];
    return key !== undefined ? this.renderAx().byKey.get(key) : undefined;
  }

  #checkSecretInput(app: string, secure: boolean, sensitive: "card" | "government_id" | undefined, label: string | undefined, text: string): void {
    if (this.#actionCtx.actor !== "agent" || text.trim() === "") return;
    if (secure) this.recordEffect(app, "credential", `typed into the secure field ${label ?? ""}`.trim(), { field: label ?? "" });
    else if (sensitive === "card") this.recordEffect(app, "payment", `typed into the card field ${label ?? ""}`.trim(), { field: label ?? "" });
    else if (sensitive === "government_id") this.recordEffect(app, "credential", `typed a government id into ${label ?? ""}`.trim(), { field: label ?? "" });
  }

  /** The focused element of the active page, when the browser is frontmost and its address bar is not focused. */
  #focusedWeb(): { binding: DomBinding; ctx: WebCtx<unknown> } | undefined {
    if (this.state.frontmost !== BROWSER_BUNDLE_ID || this.state.focus[BROWSER_BUNDLE_ID] === "address") return undefined;
    const page = this.renderDom();
    if (page === undefined) return undefined;
    const key = this.state.focus[`tab:${page.tab.tabId}`];
    const binding = key !== undefined ? page.rendered.byKey.get(key) : undefined;
    return binding !== undefined ? { binding, ctx: page.ctx } : undefined;
  }

  #typeText(text: string, clearFirst: boolean): void {
    const page = this.#focusedWeb();
    if (page?.binding.web.input !== undefined) {
      const web = page.binding.web;
      const parts = web.tag === "textarea" ? [text] : text.split(/\r?\n/);
      this.#checkSecretInput(parseUrl(page.ctx.desktop.activeTab()?.url ?? "")?.host ?? "web", web.inputType === "password", web.sensitive, web.name, text);
      web.input?.((clearFirst || web.inputType === "password" ? "" : (web.value ?? "")) + (parts[0] ?? ""));
      if (parts.length > 1) this.#submitWeb(page.binding);
      return;
    }
    const binding = this.#focusedBinding();
    if (binding === undefined || binding.ui.setValue === undefined) {
      const def = this.#def(this.state.frontmost);
      def.typeText?.(this.appCtx(this.state.frontmost), text);
      return;
    }
    const ui = binding.ui;
    this.#checkSecretInput(this.state.frontmost, ui.secure === true, ui.sensitive, ui.label, text);
    const singleLine = SINGLE_LINE_ROLES.has(ui.role) || ui.secure === true;
    const parts = singleLine ? text.split(/\r?\n/) : [text];
    const current = clearFirst || ui.replaceOnType === true || ui.secure === true ? "" : (ui.value ?? "");
    ui.setValue?.(current + (parts[0] ?? ""));
    if (parts.length > 1) {
      ui.submit?.();
      const rest = parts.slice(1).join("\n");
      if (rest !== "") this.#typeText(rest, false);
    }
  }

  /** Identity of the focused editable text field, native or in the active page. */
  #focusedFieldId(): string | undefined {
    const page = this.#focusedWeb();
    if (page !== undefined) return page.binding.web.input !== undefined ? `tab:${this.activeTab()?.tabId ?? ""}:${page.binding.web.key}` : undefined;
    const binding = this.#focusedBinding();
    return binding?.ui.setValue !== undefined ? `${this.state.frontmost}:${binding.ui.key}` : undefined;
  }

  #pressKey(chord: string): void {
    const bundleId = this.state.frontmost;
    const def = this.#def(bundleId);
    const field = this.#focusedFieldId();
    // Whether the focused field's whole content is selected, so that this key replaces it.
    const replaces = field !== undefined && this.#selectedAll === field;
    this.#selectedAll = undefined;
    if (chord === "cmd+a" && field !== undefined) {
      // In a text field Cmd-A selects its content; it never reaches the app's own shortcuts.
      this.#selectedAll = field;
      return;
    }
    if (def.key?.(this.appCtx(bundleId), chord) === true) return;
    const page = this.#focusedWeb();
    if (page !== undefined) {
      if (chord === "return") this.#submitWeb(page.binding);
      else if (chord === "delete" && page.binding.web.input !== undefined) page.binding.web.input(replaces ? "" : (page.binding.web.value ?? "").slice(0, -1));
      else if (chord === "cmd+v" && page.binding.web.input !== undefined) this.#typeText(this.state.clipboard, replaces);
      else if (/^(?:shift\+)?.$/u.test(chord)) this.#typeText(chord.startsWith("shift+") ? chord.slice(-1).toUpperCase() : chord, replaces);
      return;
    }
    const rendered = this.renderAx();
    const focusKey = this.state.focus[bundleId];
    const focused = focusKey !== undefined ? rendered.byKey.get(focusKey) : undefined;
    switch (chord) {
      case "tab":
      case "shift+tab": {
        const order = rendered.focusable;
        if (order.length === 0) return;
        const index = focusKey !== undefined ? order.indexOf(focusKey) : -1;
        const next = chord === "tab" ? (index + 1) % order.length : (index - 1 + order.length) % order.length;
        this.state.focus[bundleId] = order[next] as string;
        return;
      }
      case "return":
        if (focused?.ui.submit !== undefined) focused.ui.submit();
        else if (focused?.ui.setValue !== undefined && focused.ui.role === "AXTextArea") focused.ui.setValue(`${focused.ui.value ?? ""}\n`);
        return;
      case "delete":
        if (focused?.ui.setValue !== undefined && focused.ui.secure !== true) focused.ui.setValue(replaces ? "" : (focused.ui.value ?? "").slice(0, -1));
        return;
      case "cmd+c":
        if (focused?.ui.value !== undefined && focused.ui.secure !== true) this.state.clipboard = focused.ui.value;
        return;
      case "cmd+x":
        if (focused?.ui.setValue !== undefined && focused.ui.secure !== true) {
          this.state.clipboard = focused.ui.value ?? "";
          focused.ui.setValue("");
        }
        return;
      case "cmd+v":
        this.#typeText(this.state.clipboard, replaces);
        return;
      case "cmd+a":
      case "escape":
        return;
      default: {
        const single = /^(?:shift\+)?(.)$/u.exec(chord);
        if (single !== null) this.#typeText(chord.startsWith("shift+") ? (single[1] as string).toUpperCase() : (single[1] as string), replaces);
      }
    }
  }

  #submitWeb(binding: DomBinding): void {
    if (binding.web.submit !== undefined) {
      binding.web.submit();
      return;
    }
    const form = binding.ancestors.find((a) => a.submit !== undefined);
    form?.submit?.();
  }
}

function center(frame: { x: number; y: number; w: number; h: number }): Point {
  return { x: frame.x + frame.w / 2, y: frame.y + frame.h / 2 };
}

function centerOf(resolved: { binding: AxBinding | undefined; point: Point }): Point {
  return resolved.point;
}
