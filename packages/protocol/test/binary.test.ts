import { describe, expect, it } from "vitest";
import {
  BINARY_HEADER_BYTES,
  BinaryFrameError,
  MAX_BINARY_FRAME_BYTES,
  MediaFlags,
  MediaKind,
  decodeMediaFrame,
  encodeMediaFrame,
  isEndOfStream,
  pcm16DurationMs,
} from "../src/index.ts";

describe("binary media frames", () => {
  it("round-trips a frame", () => {
    const payload = new Uint8Array([1, 2, 3, 4]);
    const bytes = encodeMediaFrame({ kind: MediaKind.AUDIO_IN, streamId: 7, seq: 42, timestamp: 1_797_415_200_123, payload });
    expect(bytes.byteLength).toBe(BINARY_HEADER_BYTES + 4);
    const f = decodeMediaFrame(bytes);
    expect(f).toMatchObject({ kind: MediaKind.AUDIO_IN, streamId: 7, seq: 42, timestamp: 1_797_415_200_123, flags: 0 });
    expect(Array.from(f.payload)).toEqual([1, 2, 3, 4]);
    expect(isEndOfStream(f)).toBe(false);
  });

  it("uses the documented big-endian layout", () => {
    const bytes = encodeMediaFrame({ kind: MediaKind.VIDEO_JPEG, flags: MediaFlags.END, streamId: 1, seq: 2, timestamp: 3, payload: new Uint8Array() });
    expect(Array.from(bytes)).toEqual([1, 2, 0, 1, 0, 0, 0, 1, 0, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 3]);
  });

  it("decodes from a Node Buffer slice with a non-zero byteOffset", () => {
    const frame = encodeMediaFrame({ kind: MediaKind.AUDIO_OUT, flags: MediaFlags.END, streamId: 1, seq: 0, timestamp: 5, payload: new Uint8Array([9]) });
    const pool = Buffer.alloc(frame.byteLength + 10);
    pool.set(frame, 10);
    const f = decodeMediaFrame(pool.subarray(10));
    expect(f.kind).toBe(MediaKind.AUDIO_OUT);
    expect(isEndOfStream(f)).toBe(true);
    expect(Array.from(f.payload)).toEqual([9]);
  });

  it("rejects malformed frames", () => {
    expect(() => decodeMediaFrame(new Uint8Array(5))).toThrow(BinaryFrameError);
    const bad = encodeMediaFrame({ kind: MediaKind.AUDIO_IN, streamId: 0, seq: 0, timestamp: 0, payload: new Uint8Array() });
    bad[0] = 9;
    expect(() => decodeMediaFrame(bad)).toThrow(/version/);
    bad[0] = 1;
    bad[1] = 99;
    expect(() => decodeMediaFrame(bad)).toThrow(/kind/);
    expect(() => encodeMediaFrame({ kind: MediaKind.AUDIO_IN, streamId: -1, seq: 0, timestamp: 0, payload: new Uint8Array() })).toThrow(BinaryFrameError);
    expect(() =>
      encodeMediaFrame({ kind: MediaKind.VIDEO_JPEG, streamId: 0, seq: 0, timestamp: 0, payload: new Uint8Array(MAX_BINARY_FRAME_BYTES) }),
    ).toThrow(/exceeds/);
  });

  it("computes PCM16 durations", () => {
    expect(pcm16DurationMs(640, 16_000)).toBe(20);
  });
});
