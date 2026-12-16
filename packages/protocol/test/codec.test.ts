import { describe, expect, it } from "vitest";
import { ReplayBuffer, SeqCounter } from "../src/index.ts";

describe("SeqCounter", () => {
  it("starts at 1 and can be restored after resume", () => {
    const c = new SeqCounter();
    expect([c.next(), c.next()]).toEqual([1, 2]);
    c.restore(40);
    expect(c.next()).toBe(41);
    expect(c.last).toBe(41);
  });
});

describe("ReplayBuffer", () => {
  const msg = (seq: number) => ({ seq });

  it("returns messages after a given seq and trims on ack", () => {
    const b = new ReplayBuffer<{ seq: number }>(10);
    for (let i = 1; i <= 5; i++) b.push(msg(i));
    expect(b.since(3)?.map((m) => m.seq)).toEqual([4, 5]);
    b.ack(2);
    expect(b.size).toBe(3);
    expect(b.since(2)?.map((m) => m.seq)).toEqual([3, 4, 5]);
    expect(b.since(5)).toEqual([]);
  });

  it("signals a gap when the needed messages were evicted", () => {
    const b = new ReplayBuffer<{ seq: number }>(3);
    for (let i = 1; i <= 6; i++) b.push(msg(i));
    expect(b.since(1)).toBeUndefined();
    expect(b.since(3)?.map((m) => m.seq)).toEqual([4, 5, 6]);
  });
});
