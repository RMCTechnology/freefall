/**
 * Stable element references for DOM snapshots.
 *
 * Every element that appears in a snapshot gets a `DomRef` (`d<n>`) that stays
 * the same for the element's whole lifetime, so the planner can say "click d42"
 * against a snapshot taken seconds earlier. The primary mapping is a
 * `WeakMap<Element, DomRef>` (no leaks when the page removes elements); the
 * ref is mirrored into a `data-freefall-ref` attribute so that a re-injected
 * content script (extension reload, bfcache restore) adopts the same refs.
 */
import type { DomRef } from "@freefall/protocol";

/** Attribute used to mirror an element's ref into the page DOM. */
export const REF_ATTRIBUTE = "data-freefall-ref";

const REF_PATTERN = /^d(\d+)$/;

/** Options for {@link RefRegistry}. */
export interface RefRegistryOptions {
  /** Mirror refs into {@link REF_ATTRIBUTE} (default true). */
  markAttribute?: boolean;
}

/** Allocates and resolves stable refs for DOM elements. */
export class RefRegistry {
  readonly #byElement = new WeakMap<Element, DomRef>();
  readonly #byRef = new Map<DomRef, WeakRef<Element>>();
  readonly #markAttribute: boolean;
  #next = 1;

  constructor(options: RefRegistryOptions = {}) {
    this.#markAttribute = options.markAttribute ?? true;
  }

  /** Returns the element's ref, allocating one on first sight. */
  refFor(element: Element): DomRef {
    const known = this.#byElement.get(element);
    if (known !== undefined) return known;

    const adopted = this.#adopt(element);
    const ref = adopted ?? this.#allocate();
    this.#byElement.set(element, ref);
    this.#byRef.set(ref, new WeakRef(element));
    if (this.#markAttribute && element.getAttribute(REF_ATTRIBUTE) !== ref) {
      element.setAttribute(REF_ATTRIBUTE, ref);
    }
    return ref;
  }

  /** Returns the element's ref without allocating one. */
  peek(element: Element): DomRef | undefined {
    return this.#byElement.get(element);
  }

  /**
   * Resolves a ref to a live, connected element, or `undefined` if the element
   * was garbage-collected or removed from the document.
   */
  resolve(ref: DomRef): Element | undefined {
    const element = this.#byRef.get(ref)?.deref();
    if (element === undefined) {
      this.#byRef.delete(ref);
      return undefined;
    }
    if (!element.isConnected) return undefined;
    return element;
  }

  /**
   * Moves the allocation counter past every ref already present in `root`
   * (left by a previous content-script instance), so fresh allocations never
   * collide with refs that will be adopted later.
   */
  reserveExisting(root: ParentNode): void {
    for (const element of root.querySelectorAll(`[${REF_ATTRIBUTE}]`)) {
      const match = REF_PATTERN.exec(element.getAttribute(REF_ATTRIBUTE) ?? "");
      if (match !== null) this.#next = Math.max(this.#next, Number(match[1]) + 1);
    }
  }

  /** Drops refs whose elements were collected. Returns the number of live refs. */
  prune(): number {
    for (const [ref, weak] of this.#byRef) {
      if (weak.deref() === undefined) this.#byRef.delete(ref);
    }
    return this.#byRef.size;
  }

  /**
   * Reuses a ref already written into the element's attribute (by an earlier
   * instance of the content script), unless that ref is taken by another live
   * element (e.g. the page cloned a marked node).
   */
  #adopt(element: Element): DomRef | undefined {
    const existing = element.getAttribute(REF_ATTRIBUTE);
    if (existing === null) return undefined;
    const match = REF_PATTERN.exec(existing);
    if (match === null) return undefined;
    const owner = this.#byRef.get(existing as DomRef)?.deref();
    if (owner !== undefined && owner !== element) return undefined;
    const n = Number(match[1]);
    if (n >= this.#next) this.#next = n + 1;
    return existing as DomRef;
  }

  #allocate(): DomRef {
    for (;;) {
      const ref = `d${this.#next++}` as DomRef;
      if (this.#byRef.get(ref)?.deref() === undefined) return ref;
    }
  }
}
