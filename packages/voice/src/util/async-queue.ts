/**
 * Minimal unbounded async queue used to expose push-style event sources as
 * `AsyncIterable`s. Single consumer; `close()` ends iteration after the queue
 * drains, `fail()` rejects the pending/next read.
 */
export class AsyncQueue<T> implements AsyncIterable<T> {
  readonly #items: T[] = [];
  readonly #waiters: { resolve: (r: IteratorResult<T>) => void; reject: (e: unknown) => void }[] = [];
  #closed = false;
  #error: unknown = undefined;
  #hasError = false;

  /** Enqueue a value. Ignored after `close()`/`fail()`. */
  push(value: T): void {
    if (this.#closed) return;
    const waiter = this.#waiters.shift();
    if (waiter) waiter.resolve({ value, done: false });
    else this.#items.push(value);
  }

  /** End the stream once buffered items are consumed. Idempotent. */
  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    for (const waiter of this.#waiters.splice(0)) waiter.resolve({ value: undefined, done: true });
  }

  /** End the stream with an error delivered after buffered items. */
  fail(error: unknown): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#hasError = true;
    this.#error = error;
    for (const waiter of this.#waiters.splice(0)) waiter.reject(error);
  }

  /** True once `close()` or `fail()` was called. */
  get closed(): boolean {
    return this.#closed;
  }

  /** Number of buffered, unread items. */
  get size(): number {
    return this.#items.length;
  }

  /** Read the next item. */
  next(): Promise<IteratorResult<T>> {
    if (this.#items.length > 0) return Promise.resolve({ value: this.#items.shift() as T, done: false });
    if (this.#hasError) return Promise.reject(this.#error);
    if (this.#closed) return Promise.resolve({ value: undefined, done: true });
    return new Promise((resolve, reject) => this.#waiters.push({ resolve, reject }));
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: () => this.next(),
      return: async () => {
        this.close();
        this.#items.length = 0;
        return { value: undefined, done: true };
      },
    };
  }
}
