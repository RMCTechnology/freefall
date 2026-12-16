/**
 * Page activity tracking for incremental diffs and settle detection: a
 * MutationObserver over the document, its open shadow roots and same-origin
 * iframes, plus `input`/`change`/`scroll` listeners (value edits and scrolling
 * do not mutate the DOM but do change the snapshot).
 */
import { REF_ATTRIBUTE } from "./refs.ts";

/** Options for {@link ActivityTracker}. */
export interface ActivityTrackerOptions {
  /** Nodes whose mutations are ignored (the extension's own overlay host). */
  isExcluded?: (node: Node) => boolean;
  /** Clock (default `Date.now`). */
  now?: () => number;
}

const OBSERVE_OPTIONS: MutationObserverInit = {
  subtree: true,
  childList: true,
  attributes: true,
  characterData: true,
};

const EVENT_TYPES = ["input", "change", "scroll", "toggle"] as const;

/** Tracks DOM activity and reports it through `onActivity(at)`. */
export class ActivityTracker {
  readonly #onActivity: (at: number) => void;
  readonly #isExcluded: (node: Node) => boolean;
  readonly #now: () => number;
  readonly #observer: MutationObserver;
  readonly #observed = new WeakSet<Node>();
  readonly #listenerTargets: Array<{ target: EventTarget; type: string }> = [];
  #dirty = true;
  #lastActivityAt: number;

  constructor(onActivity: (at: number) => void, options: ActivityTrackerOptions = {}) {
    this.#onActivity = onActivity;
    this.#isExcluded = options.isExcluded ?? (() => false);
    this.#now = options.now ?? Date.now;
    this.#lastActivityAt = this.#now();
    this.#observer = new MutationObserver((records) => this.#handleRecords(records));
  }

  /** True when something changed since the last {@link markClean}. */
  get dirty(): boolean {
    return this.#dirty;
  }

  /** Time of the last relevant change. */
  get lastActivityAt(): number {
    return this.#lastActivityAt;
  }

  /** Clears the dirty flag (call after taking a snapshot). */
  markClean(): void {
    this.#dirty = false;
  }

  /** Starts observing each root not yet observed (documents and shadow roots). */
  observe(roots: Iterable<Document | ShadowRoot>): void {
    for (const root of roots) {
      if (this.#observed.has(root)) continue;
      this.#observed.add(root);
      this.#observer.observe(root, OBSERVE_OPTIONS);
      for (const type of EVENT_TYPES) {
        root.addEventListener(type, this.#onEvent, { capture: true, passive: true });
        this.#listenerTargets.push({ target: root, type });
      }
      const win = (root as Document).defaultView;
      if (win) {
        win.addEventListener("resize", this.#onEvent, { passive: true });
        this.#listenerTargets.push({ target: win, type: "resize" });
      }
    }
  }

  /** Records activity that happened outside the DOM (e.g. after an action). */
  touch(at: number = this.#now()): void {
    this.#dirty = true;
    this.#lastActivityAt = at;
    this.#onActivity(at);
  }

  /** Stops observing everything. */
  disconnect(): void {
    this.#observer.disconnect();
    for (const { target, type } of this.#listenerTargets) {
      target.removeEventListener(type, this.#onEvent, { capture: true });
    }
    this.#listenerTargets.length = 0;
  }

  readonly #onEvent = (event: Event): void => {
    const target = event.target;
    if (typeof target === "object" && target !== null && "nodeType" in target && this.#isExcluded(target as Node)) return;
    this.touch();
  };

  #handleRecords(records: MutationRecord[]): void {
    const relevant = records.some((record) => {
      if (record.type === "attributes" && record.attributeName === REF_ATTRIBUTE) return false;
      if (this.#isExcluded(record.target)) return false;
      if (record.type === "childList") {
        // Inserting or removing only the extension's own overlay host is not page activity.
        const nodes = [...Array.from(record.addedNodes), ...Array.from(record.removedNodes)];
        if (nodes.length > 0 && nodes.every((node) => this.#isExcluded(node))) return false;
      }
      return true;
    });
    if (relevant) this.touch();
  }
}
